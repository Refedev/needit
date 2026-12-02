const express = require('express');
const { z } = require('zod');
const { pool } = require('../db/database');
const { authenticateToken } = require('../middleware/auth');
const { validate } = require('../middleware/validate');

const router = express.Router();

const markReadSchema = z.object({
    id: z.coerce.number().int().positive().optional()
});

router.get('/', authenticateToken, async (req, res, next) => {
    try {
        const [listRes, countRes] = await Promise.all([
            pool.query(
                `SELECT n.id, n.type, n.post_id, n.comment_id, n.message, n.is_read, n.created_at,
                        u.username AS actor_username, u.avatar_url AS actor_avatar
                 FROM notifications n
                 LEFT JOIN users u ON n.actor_id = u.id
                 WHERE n.user_id = $1
                 ORDER BY n.created_at DESC
                 LIMIT 30`,
                [req.user.id]
            ),
            pool.query(
                'SELECT COUNT(*)::int AS unread FROM notifications WHERE user_id = $1 AND is_read = FALSE',
                [req.user.id]
            )
        ]);

        res.json({
            notifications: listRes.rows,
            unreadCount: countRes.rows[0].unread
        });
    } catch (err) {
        next(err);
    }
});

router.put('/read', authenticateToken, validate({ body: markReadSchema }), async (req, res, next) => {
    const { id } = req.validated.body;
    try {
        if (id) {
            await pool.query(
                'UPDATE notifications SET is_read = TRUE WHERE id = $1 AND user_id = $2',
                [id, req.user.id]
            );
        } else {
            await pool.query(
                'UPDATE notifications SET is_read = TRUE WHERE user_id = $1 AND is_read = FALSE',
                [req.user.id]
            );
        }

        const countRes = await pool.query(
            'SELECT COUNT(*)::int AS unread FROM notifications WHERE user_id = $1 AND is_read = FALSE',
            [req.user.id]
        );
        res.json({ unreadCount: countRes.rows[0].unread });
    } catch (err) {
        next(err);
    }
});

module.exports = router;
