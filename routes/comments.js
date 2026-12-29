const express = require('express');
const { z } = require('zod');
const { pool } = require('../db/database');
const { authenticateToken, optionalAuth } = require('../middleware/auth');
const { validate, idParamSchema } = require('../middleware/validate');
const { upload, uploadBufferToCloudinary, deleteMediaList } = require('../config/cloudinary');
const { createNotification } = require('../utils/notifications');
const { notifyMentions } = require('../utils/mentions');
const { POPULAR_AUTHOR_KARMA_THRESHOLD, grantExclusiveAward } = require('../config/awards');
const { emitToPost } = require('../socket');
const { safeRecordDailyStreak, checkAndNotifyVoteMilestone } = require('../utils/retention');
const AppError = require('../utils/AppError');

const router = express.Router();

const postIdParamSchema = z.object({
    postId: z.coerce.number().int().positive('Geçersiz gönderi kimliği.')
});

const getCommentsQuerySchema = z.object({
    sort: z.enum(['best', 'new', 'old', 'controversial']).default('best')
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
        else if (sort === 'controversial') {
            orderBy = `(CASE WHEN COALESCE(cv_agg.upvotes, 0) > 0 AND COALESCE(cv_agg.downvotes, 0) > 0 THEN (cv_agg.upvotes + cv_agg.downvotes)::float * (LEAST(cv_agg.upvotes, cv_agg.downvotes)::float / GREATEST(cv_agg.upvotes, cv_agg.downvotes)::float) ELSE 0 END) DESC, c.created_at ASC`;
        }

        const result = await pool.query(
            `SELECT
                c.id,
                c.post_id,
                c.user_id,
                c.parent_id,
                c.content,
                c.media_url,
                c.is_edited,
                c.is_deleted,
                c.deleted_by,
                c.created_at,
                c.updated_at,
                u.username,
                u.avatar_url,
                COALESCE(cv_agg.score, 0)::int AS score,
                COALESCE(my_cv.vote_type, 0)::int AS user_vote,
                CASE WHEN $2::int IS NOT NULL AND ub.id IS NOT NULL THEN TRUE ELSE FALSE END AS is_blocked_author,
                p.user_id AS post_author_id,
                cm.role AS author_role,
                cm.user_flair AS author_flair
             FROM comments c
             JOIN users u ON c.user_id = u.id
             JOIN posts p ON p.id = c.post_id
             LEFT JOIN community_members cm ON cm.community_id = p.community_id AND cm.user_id = c.user_id
             LEFT JOIN (
                SELECT comment_id,
                       SUM(vote_type)::int AS score,
                       SUM(CASE WHEN vote_type = 1 THEN 1 ELSE 0 END)::int AS upvotes,
                       SUM(CASE WHEN vote_type = -1 THEN 1 ELSE 0 END)::int AS downvotes
                FROM comment_votes
                GROUP BY comment_id
             ) cv_agg ON cv_agg.comment_id = c.id
             LEFT JOIN comment_votes my_cv ON my_cv.comment_id = c.id AND my_cv.user_id = $2
             LEFT JOIN user_blocks ub ON ub.blocker_id = $2 AND ub.blocked_id = c.user_id
             WHERE c.post_id = $1
             ORDER BY ${orderBy}`,
            [postId, userId]
        );

        const comments = result.rows.map((row) => {
            if (row.is_deleted) {
                return {
                    id: row.id,
                    post_id: row.post_id,
                    user_id: null,
                    parent_id: row.parent_id,
                    content: '',
                    media_url: null,
                    is_edited: false,
                    is_deleted: true,
                    deleted_by: row.deleted_by || 'user',
                    created_at: row.created_at,
                    updated_at: row.updated_at,
                    username: '[silindi]',
                    avatar_url: null,
                    score: Number(row.score || 0),
                    user_vote: 0,
                    is_op: false,
                    author_role: null,
                    author_flair: null
                };
            }
            if (row.is_blocked_author) {
                return {
                    id: row.id,
                    post_id: row.post_id,
                    user_id: null,
                    parent_id: row.parent_id,
                    content: '',
                    media_url: null,
                    is_edited: false,
                    is_deleted: false,
                    is_blocked_author: true,
                    created_at: row.created_at,
                    updated_at: row.updated_at,
                    username: '[engellenen kullanıcı]',
                    avatar_url: null,
                    score: Number(row.score || 0),
                    user_vote: 0,
                    is_op: false,
                    author_role: null,
                    author_flair: null
                };
            }
            const { post_author_id, author_role, author_flair, ...cleanRow } = row;
            return {
                ...cleanRow,
                score: Number(row.score || 0),
                user_vote: Number(row.user_vote || 0),
                is_edited: Boolean(row.is_edited),
                is_deleted: false,
                is_op: Boolean(row.user_id && row.user_id === post_author_id),
                author_role: (author_role === 'admin' || author_role === 'moderator') ? author_role : null,
                author_flair: author_flair || null
            };
        });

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
        const postRes = await pool.query('SELECT id, user_id, community_id, is_locked, is_removed FROM posts WHERE id = $1', [postId]);
        const post = postRes.rows[0];
        if (!post || post.is_removed) {
            return next(new AppError(404, 'Gönderi bulunamadı.'));
        }
        if (post.is_locked) {
            return next(new AppError(403, 'Bu gönderide yorumlar kilitlenmiştir.'));
        }
        if (post.community_id) {
            const banRes = await pool.query(
                'SELECT id FROM community_bans WHERE community_id = $1 AND user_id = $2',
                [post.community_id, userId]
            );
            if (banRes.rows.length > 0) {
                return next(new AppError(403, 'Bu topluluktan yasaklandınız.'));
            }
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
        const notifiedIds = [];
        if (parentComment && parentComment.user_id !== userId) {
            notifiedIds.push(parentComment.user_id);
            await createNotification(pool, io, {
                userId: parentComment.user_id,
                actorId: userId,
                type: 'reply',
                postId,
                commentId: created.id,
                message: `${req.user.username} yorumuna yanıt verdi.`
            });
        }

        // Notify all users following this post (post author follows their own post by default)
        const followersRes = await pool.query(
            'SELECT user_id FROM post_follows WHERE post_id = $1',
            [postId]
        );
        for (const row of followersRes.rows) {
            const followerId = row.user_id;
            if (followerId === userId || notifiedIds.includes(followerId)) continue;
            notifiedIds.push(followerId);
            const isPostOwner = followerId === post.user_id;
            await createNotification(pool, io, {
                userId: followerId,
                actorId: userId,
                type: 'comment',
                postId,
                commentId: created.id,
                message: isPostOwner
                    ? `${req.user.username} gönderine yorum yaptı.`
                    : `${req.user.username} takip ettiğin gönderiye yorum yaptı.`
            });
        }

        if (rawContent) {
            await notifyMentions(pool, io, {
                text: rawContent,
                actorId: userId,
                actorUsername: req.user.username,
                postId,
                commentId: created.id,
                excludeUserIds: notifiedIds
            });
        }

        const userRes = await pool.query('SELECT username, avatar_url FROM users WHERE id = $1', [userId]);
        await safeRecordDailyStreak(pool, userId, { io });
        if (io) {
            emitToPost(io, postId, 'new_comment', {
                post_id: postId,
                comment_id: created.id,
                user_id: userId,
                username: userRes.rows[0]?.username || req.user.username
            });
        }

        res.status(201).json({
            ...created,
            username: userRes.rows[0]?.username || req.user.username,
            avatar_url: userRes.rows[0]?.avatar_url || null,
            score: 1,
            user_vote: 1,
            is_edited: false,
            is_deleted: false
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
        const checkResult = await pool.query('SELECT user_id, is_deleted FROM comments WHERE id = $1', [commentId]);
        const comment = checkResult.rows[0];
        if (!comment) {
            return next(new AppError(404, 'Yorum bulunamadı.'));
        }
        if (comment.is_deleted) {
            return next(new AppError(400, 'Silinmiş yorum düzenlenemez.'));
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
            `SELECT c.id, c.user_id, c.media_url, c.is_deleted, p.community_id
             FROM comments c
             JOIN posts p ON c.post_id = p.id
             WHERE c.id = $1`,
            [commentId]
        );
        const comment = checkResult.rows[0];
        if (!comment) {
            return next(new AppError(404, 'Yorum bulunamadı.'));
        }

        const isOwner = comment.user_id === userId;
        let isMod = false;
        if (!isOwner && comment.community_id) {
            const modRes = await pool.query(
                `SELECT role FROM community_members
                 WHERE community_id = $1 AND user_id = $2 AND role IN ('admin', 'moderator')`,
                [comment.community_id, userId]
            );
            isMod = modRes.rows.length > 0;
        }

        if (!isOwner && !isMod) {
            return next(new AppError(403, 'Bu yorumu silme yetkiniz yok.'));
        }

        if (!comment.is_deleted) {
            const deletedBy = isOwner ? 'user' : 'moderator';
            await pool.query(
                `UPDATE comments
                 SET is_deleted = TRUE, deleted_by = $1, content = '', media_url = NULL, updated_at = NOW()
                 WHERE id = $2`,
                [deletedBy, commentId]
            );
            await deleteMediaList(comment.media_url, 'image');
        }

        res.json({ message: 'Yorum silindi.', softDeleted: true });
    } catch (err) {
        next(err);
    }
});

router.post('/:id/vote', authenticateToken, validate({ params: idParamSchema, body: voteSchema }), async (req, res, next) => {
    const commentId = req.validated.params.id;
    const userId = req.user.id;
    const { voteType } = req.validated.body;

    const client = await pool.connect();
    let committed = false;
    let commentOwner = null;
    let karmaChange = 0;
    let finalUserVote = 0;
    let finalScore = 0;
    try {
        await client.query('BEGIN');

        const commRes = await client.query('SELECT user_id, post_id, is_deleted FROM comments WHERE id = $1 FOR UPDATE', [commentId]);
        commentOwner = commRes.rows[0];
        if (!commentOwner) {
            await client.query('ROLLBACK');
            return next(new AppError(404, 'Yorum bulunamadı.'));
        }
        if (commentOwner.is_deleted) {
            await client.query('ROLLBACK');
            return next(new AppError(400, 'Silinmiş yoruma oy verilemez.'));
        }

        const existingRes = await client.query(
            'SELECT vote_type FROM comment_votes WHERE comment_id = $1 AND user_id = $2 FOR UPDATE',
            [commentId, userId]
        );
        const existingVote = existingRes.rows[0];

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
                `UPDATE users
                 SET comment_karma = comment_karma + $1,
                     karma = karma + $1
                 WHERE id = $2
                 RETURNING karma`,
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
        finalScore = scoreRes.rows[0].score;

        await client.query('COMMIT');
        committed = true;
    } catch (err) {
        await client.query('ROLLBACK');
        return next(err);
    } finally {
        client.release();
    }

    if (committed) {
        const io = req.app.get('io');
        if (finalUserVote !== 0) {
            await safeRecordDailyStreak(pool, userId, { io });
        }
        if (karmaChange > 0 && finalUserVote === 1 && commentOwner.user_id !== userId) {
            await checkAndNotifyVoteMilestone(pool, io, {
                targetType: 'comment',
                targetId: commentId,
                ownerId: commentOwner.user_id,
                actorId: userId,
                score: finalScore,
                postId: commentOwner.post_id
            });
        }
        res.json({
            score: finalScore,
            user_vote: finalUserVote
        });
    }
});

router.post('/:id/report', authenticateToken, validate({ params: idParamSchema, body: reportSchema }), async (req, res, next) => {
    const commentId = req.validated.params.id;
    const { reason } = req.validated.body;

    try {
        const commRes = await pool.query('SELECT id, is_deleted FROM comments WHERE id = $1', [commentId]);
        if (commRes.rows.length === 0 || commRes.rows[0].is_deleted) {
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
