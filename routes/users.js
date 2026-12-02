const express = require('express');
const { z } = require('zod');
const { pool } = require('../db/database');
const { authenticateToken, optionalAuth } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { stripHtml, parseMediaList } = require('../utils/sanitize');
const { EXCLUSIVE_AWARDS } = require('../config/awards');
const AppError = require('../utils/AppError');

const router = express.Router();

const paginationQuerySchema = z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(15)
});

const bioSchema = z.object({
    bio: z.string().trim().max(300, 'Biyografi en fazla 300 karakter olabilir.')
});

router.get('/me/saved', authenticateToken, validate({ query: paginationQuerySchema }), async (req, res, next) => {
    const { page, limit } = req.validated.query;
    const offset = (page - 1) * limit;
    const userId = req.user.id;

    try {
        const countRes = await pool.query(
            'SELECT COUNT(*)::int AS total FROM saved_posts WHERE user_id = $1',
            [userId]
        );
        const total = countRes.rows[0].total;

        const result = await pool.query(
            `SELECT
                p.*,
                u.username,
                u.avatar_url,
                c.name AS community_name,
                c.display_name AS community_display_name,
                c.banner_color AS community_banner_color,
                COALESCE(v_agg.score, 0)::int AS score,
                COALESCE(cm_agg.comment_count, 0)::int AS comment_count,
                COALESCE(pa_agg.award_count, 0)::int AS award_count,
                COALESCE(my_v.vote_type, 0)::int AS user_vote,
                TRUE AS is_saved
             FROM saved_posts sp
             JOIN posts p ON sp.post_id = p.id
             JOIN users u ON p.user_id = u.id
             LEFT JOIN communities c ON p.community_id = c.id
             LEFT JOIN (SELECT post_id, SUM(vote_type)::int AS score FROM votes GROUP BY post_id) v_agg ON v_agg.post_id = p.id
             LEFT JOIN (SELECT post_id, COUNT(*)::int AS comment_count FROM comments GROUP BY post_id) cm_agg ON cm_agg.post_id = p.id
             LEFT JOIN (SELECT post_id, COUNT(*)::int AS award_count FROM post_awards GROUP BY post_id) pa_agg ON pa_agg.post_id = p.id
             LEFT JOIN votes my_v ON my_v.post_id = p.id AND my_v.user_id = $1
             WHERE sp.user_id = $1
             ORDER BY sp.created_at DESC
             LIMIT $2 OFFSET $3`,
            [userId, limit, offset]
        );

        const posts = result.rows.map((row) => ({
            ...row,
            is_edited: Boolean(row.is_edited),
            media: parseMediaList(row.media_url, row.type)
        }));

        res.json({
            posts,
            pagination: {
                page,
                limit,
                total,
                totalPages: Math.ceil(total / limit),
                hasMore: offset + posts.length < total
            }
        });
    } catch (err) {
        next(err);
    }
});

router.put('/me/bio', authenticateToken, validate({ body: bioSchema }), async (req, res, next) => {
    const { bio } = req.validated.body;
    try {
        await pool.query('UPDATE users SET bio = $1 WHERE id = $2', [bio, req.user.id]);
        res.json({ message: 'Biyografi güncellendi.', bio });
    } catch (err) {
        next(err);
    }
});

router.get('/profile/:username', async (req, res, next) => {
    try {
        const result = await pool.query(
            `SELECT
                u.id,
                u.username,
                u.karma::int AS karma,
                u.avatar_url,
                u.avatar_config,
                u.bio,
                u.created_at,
                (SELECT COUNT(*)::int FROM posts WHERE user_id = u.id) AS post_count,
                (SELECT COUNT(*)::int FROM comments WHERE user_id = u.id) AS comment_count
             FROM users u
             WHERE u.username = $1`,
            [req.params.username]
        );
        const user = result.rows[0];
        if (!user) {
            return next(new AppError(404, 'Kullanıcı bulunamadı.'));
        }

        const awardsRes = await pool.query(
            'SELECT award_type, created_at FROM user_exclusive_awards WHERE user_id = $1 ORDER BY created_at ASC',
            [user.id]
        );
        user.exclusiveAwards = awardsRes.rows.map((a) => ({
            award_type: a.award_type,
            icon: EXCLUSIVE_AWARDS[a.award_type]?.icon || '🏅',
            description: EXCLUSIVE_AWARDS[a.award_type]?.description || ''
        }));

        res.json(user);
    } catch (err) {
        next(err);
    }
});

router.get('/profile/:username/posts', optionalAuth, validate({ query: paginationQuerySchema }), async (req, res, next) => {
    const { page, limit } = req.validated.query;
    const offset = (page - 1) * limit;
    const currentUserId = req.user ? req.user.id : null;

    try {
        const result = await pool.query(
            `SELECT
                p.*,
                u.username,
                u.avatar_url,
                c.name AS community_name,
                c.display_name AS community_display_name,
                c.banner_color AS community_banner_color,
                COALESCE(v_agg.score, 0)::int AS score,
                COALESCE(cm_agg.comment_count, 0)::int AS comment_count,
                COALESCE(pa_agg.award_count, 0)::int AS award_count,
                COALESCE(my_v.vote_type, 0)::int AS user_vote,
                CASE WHEN $2::int IS NOT NULL AND sp.id IS NOT NULL THEN TRUE ELSE FALSE END AS is_saved
             FROM posts p
             JOIN users u ON p.user_id = u.id
             LEFT JOIN communities c ON p.community_id = c.id
             LEFT JOIN (SELECT post_id, SUM(vote_type)::int AS score FROM votes GROUP BY post_id) v_agg ON v_agg.post_id = p.id
             LEFT JOIN (SELECT post_id, COUNT(*)::int AS comment_count FROM comments GROUP BY post_id) cm_agg ON cm_agg.post_id = p.id
             LEFT JOIN (SELECT post_id, COUNT(*)::int AS award_count FROM post_awards GROUP BY post_id) pa_agg ON pa_agg.post_id = p.id
             LEFT JOIN votes my_v ON my_v.post_id = p.id AND my_v.user_id = $2
             LEFT JOIN saved_posts sp ON sp.post_id = p.id AND sp.user_id = $2
             WHERE u.username = $1
             ORDER BY p.created_at DESC
             LIMIT $3 OFFSET $4`,
            [req.params.username, currentUserId, limit, offset]
        );

        res.json(
            result.rows.map((row) => ({
                ...row,
                is_edited: Boolean(row.is_edited),
                media: parseMediaList(row.media_url, row.type)
            }))
        );
    } catch (err) {
        next(err);
    }
});

router.get('/profile/:username/comments', validate({ query: paginationQuerySchema }), async (req, res, next) => {
    const { page, limit } = req.validated.query;
    const offset = (page - 1) * limit;

    try {
        const result = await pool.query(
            `SELECT
                c.id,
                c.post_id,
                c.user_id,
                c.parent_id,
                c.content,
                c.is_edited,
                c.created_at,
                p.title AS post_title,
                p.content AS post_content,
                COALESCE((SELECT SUM(vote_type)::int FROM comment_votes WHERE comment_id = c.id), 0) AS score
             FROM comments c
             JOIN users u ON c.user_id = u.id
             JOIN posts p ON c.post_id = p.id
             WHERE u.username = $1
             ORDER BY c.created_at DESC
             LIMIT $2 OFFSET $3`,
            [req.params.username, limit, offset]
        );

        const comments = result.rows.map((row) => {
            const plainPost = stripHtml(row.post_content || '');
            return {
                id: row.id,
                post_id: row.post_id,
                parent_id: row.parent_id,
                content: row.content,
                is_edited: Boolean(row.is_edited),
                created_at: row.created_at,
                score: Number(row.score || 0),
                post_title: row.post_title || '',
                post_snippet: plainPost.slice(0, 100)
            };
        });

        res.json(comments);
    } catch (err) {
        next(err);
    }
});

module.exports = router;
