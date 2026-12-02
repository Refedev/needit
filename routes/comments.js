const express = require('express');
const { z } = require('zod');
const { pool } = require('../db/database');
const { authenticateToken, optionalAuth } = require('../middleware/auth');
const { validate, idParamSchema } = require('../middleware/validate');
const { upload, uploadBufferToCloudinary, deleteMediaList } = require('../config/cloudinary');
const { createNotification } = require('../utils/notifications');
const { POPULAR_AUTHOR_KARMA_THRESHOLD, grantExclusiveAward } = require('../config/awards');
const AppError = require('../utils/AppError');

const router = express.Router();

const postIdParamSchema = z.object({
    postId: z.coerce.number().int().positive('Geçersiz gönderi kimliği.')
});

const getCommentsQuerySchema = z.object({
    sort: z.enum(['best', 'new', 'old']).default('best')
});

const editCommentSchema = z.object({
    content: z.string().trim().min(1, 'Yorum boş olamaz.').max(5000, 'Yorum en fazla 5000 karakter olabilir.')
});

const voteSchema = z.object({
    voteType: z.union([z.literal(1), z.literal(-1)], {
        error: 'Oy değeri yalnızca 1 veya -1 olabilir.'
    })
});

const reportSchema = z.object({
    reason: z.string().trim().min(5, 'Şikayet sebebi en az 5 karakter olmalıdır.').max(300)
});

router.get('/:postId', optionalAuth, validate({ params: postIdParamSchema, query: getCommentsQuerySchema }), async (req, res, next) => {
    const { postId } = req.validated.params;
    const { sort } = req.validated.query;
    const userId = req.user ? req.user.id : null;

    try {
        let orderBy = 'score DESC, c.created_at ASC';
        if (sort === 'new') orderBy = 'c.created_at DESC';
        else if (sort === 'old') orderBy = 'c.created_at ASC';

        const result = await pool.query(
            `SELECT
                c.id,
                c.post_id,
                c.user_id,
                c.parent_id,
                c.content,
                c.media_url,
                c.is_edited,
                c.created_at,
                c.updated_at,
                u.username,
                u.avatar_url,
                COALESCE(cv_agg.score, 0)::int AS score,
                COALESCE(my_cv.vote_type, 0)::int AS user_vote
             FROM comments c
             JOIN users u ON c.user_id = u.id
             LEFT JOIN (
                SELECT comment_id, SUM(vote_type)::int AS score
                FROM comment_votes
                GROUP BY comment_id
             ) cv_agg ON cv_agg.comment_id = c.id
             LEFT JOIN comment_votes my_cv ON my_cv.comment_id = c.id AND my_cv.user_id = $2
             WHERE c.post_id = $1
             ORDER BY ${orderBy}`,
            [postId, userId]
        );

        const comments = result.rows.map((row) => ({
            ...row,
            score: Number(row.score || 0),
            user_vote: Number(row.user_vote || 0),
            is_edited: Boolean(row.is_edited)
        }));

        res.json(comments);
    } catch (err) {
        next(err);
    }
});

router.post('/:postId', authenticateToken, validate({ params: postIdParamSchema }), upload.single('media'), async (req, res, next) => {
    const { postId } = req.validated.params;
    const userId = req.user.id;
    const rawContent = typeof req.body.content === 'string' ? req.body.content.trim() : '';

    if (rawContent.length > 5000) {
        return next(new AppError(400, 'Yorum en fazla 5000 karakter olabilir.'));
    }

    let parentId = null;
    if (req.body.parentId !== undefined && req.body.parentId !== '' && req.body.parentId !== 'null') {
        const parsed = Number(req.body.parentId);
        if (!Number.isInteger(parsed) || parsed <= 0) {
            return next(new AppError(400, 'Geçersiz üst yorum kimliği.'));
        }
        parentId = parsed;
    }

    if (!rawContent && !req.file) {
        return next(new AppError(400, 'Yorum metni veya görsel eklemelisiniz.'));
    }

    try {
        const postRes = await pool.query('SELECT id, user_id FROM posts WHERE id = $1', [postId]);
        const post = postRes.rows[0];
        if (!post) {
            return next(new AppError(404, 'Gönderi bulunamadı.'));
        }

        let parentComment = null;
        if (parentId !== null) {
            const parentRes = await pool.query('SELECT id, post_id, user_id FROM comments WHERE id = $1', [parentId]);
            parentComment = parentRes.rows[0];
            if (!parentComment || parentComment.post_id !== postId) {
                return next(new AppError(400, 'Yanıtlanan yorum bu gönderiye ait değil.'));
            }
        }

        let mediaUrl = null;
        if (req.file) {
            const uploaded = await uploadBufferToCloudinary(req.file, 'needit_comments');
            mediaUrl = JSON.stringify([uploaded]);
        }

        const insertRes = await pool.query(
            `INSERT INTO comments (post_id, user_id, parent_id, content, media_url)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING *`,
            [postId, userId, parentId, rawContent, mediaUrl]
        );
        const created = insertRes.rows[0];

        await pool.query(
            'INSERT INTO comment_votes (comment_id, user_id, vote_type) VALUES ($1, $2, 1) ON CONFLICT DO NOTHING',
            [created.id, userId]
        );

        const io = req.app.get('io');
        if (parentComment && parentComment.user_id !== userId) {
            await createNotification(pool, io, {
                userId: parentComment.user_id,
                actorId: userId,
                type: 'reply',
                postId,
                commentId: created.id,
                message: `${req.user.username} yorumuna yanıt verdi.`
            });
        }
        if (post.user_id !== userId && (!parentComment || parentComment.user_id !== post.user_id)) {
            await createNotification(pool, io, {
                userId: post.user_id,
                actorId: userId,
                type: 'comment',
                postId,
                commentId: created.id,
                message: `${req.user.username} gönderine yorum yaptı.`
            });
        }

        const userRes = await pool.query('SELECT username, avatar_url FROM users WHERE id = $1', [userId]);

        res.status(201).json({
            ...created,
            username: userRes.rows[0]?.username || req.user.username,
            avatar_url: userRes.rows[0]?.avatar_url || null,
            score: 1,
            user_vote: 1,
            is_edited: false
        });
    } catch (err) {
        next(err);
    }
});

router.put('/:id', authenticateToken, validate({ params: idParamSchema, body: editCommentSchema }), async (req, res, next) => {
    const commentId = req.validated.params.id;
    const userId = req.user.id;
    const { content } = req.validated.body;

    try {
        const checkResult = await pool.query('SELECT user_id FROM comments WHERE id = $1', [commentId]);
        const comment = checkResult.rows[0];
        if (!comment) {
            return next(new AppError(404, 'Yorum bulunamadı.'));
        }
        if (comment.user_id !== userId) {
            return next(new AppError(403, 'Bu yorumu düzenleme yetkiniz yok.'));
        }

        await pool.query(
            'UPDATE comments SET content = $1, is_edited = TRUE, updated_at = NOW() WHERE id = $2',
            [content, commentId]
        );
        res.json({ message: 'Yorum güncellendi.' });
    } catch (err) {
        next(err);
    }
});

router.delete('/:id', authenticateToken, validate({ params: idParamSchema }), async (req, res, next) => {
    const commentId = req.validated.params.id;
    const userId = req.user.id;

    try {
        const checkResult = await pool.query(
            `SELECT c.id, c.user_id, c.media_url, p.community_id
             FROM comments c
             JOIN posts p ON c.post_id = p.id
             WHERE c.id = $1`,
            [commentId]
        );
        const comment = checkResult.rows[0];
        if (!comment) {
            return next(new AppError(404, 'Yorum bulunamadı.'));
        }

        let isAllowed = comment.user_id === userId;
        if (!isAllowed && comment.community_id) {
            const modRes = await pool.query(
                `SELECT role FROM community_members
                 WHERE community_id = $1 AND user_id = $2 AND role IN ('admin', 'moderator')`,
                [comment.community_id, userId]
            );
            isAllowed = modRes.rows.length > 0;
        }

        if (!isAllowed) {
            return next(new AppError(403, 'Bu yorumu silme yetkiniz yok.'));
        }

        await pool.query('DELETE FROM comments WHERE id = $1', [commentId]);
        await deleteMediaList(comment.media_url, 'image');
        res.json({ message: 'Yorum silindi.' });
    } catch (err) {
        next(err);
    }
});

router.post('/:id/vote', authenticateToken, validate({ params: idParamSchema, body: voteSchema }), async (req, res, next) => {
    const commentId = req.validated.params.id;
    const userId = req.user.id;
    const { voteType } = req.validated.body;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const commRes = await client.query('SELECT user_id FROM comments WHERE id = $1 FOR UPDATE', [commentId]);
        const commentOwner = commRes.rows[0];
        if (!commentOwner) {
            await client.query('ROLLBACK');
            return next(new AppError(404, 'Yorum bulunamadı.'));
        }

        const existingRes = await client.query(
            'SELECT vote_type FROM comment_votes WHERE comment_id = $1 AND user_id = $2 FOR UPDATE',
            [commentId, userId]
        );
        const existingVote = existingRes.rows[0];

        let karmaChange = 0;
        let finalUserVote = 0;

        if (existingVote) {
            if (existingVote.vote_type === voteType) {
                await client.query('DELETE FROM comment_votes WHERE comment_id = $1 AND user_id = $2', [commentId, userId]);
                karmaChange = existingVote.vote_type === 1 ? -1 : 1;
                finalUserVote = 0;
            } else {
                await client.query('UPDATE comment_votes SET vote_type = $1 WHERE comment_id = $2 AND user_id = $3', [voteType, commentId, userId]);
                karmaChange = voteType === 1 ? 2 : -2;
                finalUserVote = voteType;
            }
        } else {
            await client.query('INSERT INTO comment_votes (comment_id, user_id, vote_type) VALUES ($1, $2, $3)', [commentId, userId, voteType]);
            karmaChange = voteType;
            finalUserVote = voteType;
        }

        if (karmaChange !== 0 && commentOwner.user_id !== userId) {
            const ownerRes = await client.query(
                'UPDATE users SET karma = karma + $1 WHERE id = $2 RETURNING karma',
                [karmaChange, commentOwner.user_id]
            );
            if (ownerRes.rows[0] && ownerRes.rows[0].karma >= POPULAR_AUTHOR_KARMA_THRESHOLD) {
                await grantExclusiveAward(client, commentOwner.user_id, 'Popüler Yazar');
            }
        }

        const scoreRes = await client.query(
            'SELECT COALESCE(SUM(vote_type), 0)::int AS score FROM comment_votes WHERE comment_id = $1',
            [commentId]
        );

        await client.query('COMMIT');
        res.json({
            score: scoreRes.rows[0].score,
            user_vote: finalUserVote
        });
    } catch (err) {
        await client.query('ROLLBACK');
        next(err);
    } finally {
        client.release();
    }
});

router.post('/:id/report', authenticateToken, validate({ params: idParamSchema, body: reportSchema }), async (req, res, next) => {
    const commentId = req.validated.params.id;
    const { reason } = req.validated.body;

    try {
        const commRes = await pool.query('SELECT id FROM comments WHERE id = $1', [commentId]);
        if (commRes.rows.length === 0) {
            return next(new AppError(404, 'Yorum bulunamadı.'));
        }

        await pool.query(
            `INSERT INTO reports (reporter_id, target_type, target_id, reason)
             VALUES ($1, 'comment', $2, $3)`,
            [req.user.id, commentId, reason]
        );
        res.status(201).json({ message: 'Şikayetiniz alındı. Teşekkürler.' });
    } catch (err) {
        next(err);
    }
});

module.exports = router;
