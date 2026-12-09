const express = require('express');
const { z } = require('zod');
const { pool } = require('../db/database');
const { authenticateToken } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { emitToUser, isUserOnline } = require('../socket');
const { sendPushToUser } = require('../utils/webPush');
const AppError = require('../utils/AppError');

const router = express.Router();

const dmUsersQuerySchema = z.object({
    q: z.string().trim().max(50).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(30)
});

const historyParamsSchema = z.object({
    userId: z.coerce.number().int().positive('Geçersiz kullanıcı kimliği.')
});

const historyQuerySchema = z.object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    before: z.coerce.number().int().positive().optional()
});

const sendMessageSchema = z.object({
    receiverId: z.coerce.number().int().positive('Geçersiz alıcı.'),
    content: z.string().trim().min(1, 'Mesaj boş olamaz.').max(2000, 'Mesaj en fazla 2000 karakter olabilir.')
});

router.get('/users', authenticateToken, validate({ query: dmUsersQuerySchema }), async (req, res, next) => {
    const { q, limit } = req.validated.query;
    const currentUserId = req.user.id;

    try {
        const params = [currentUserId];
        let searchSql = '';
        if (q) {
            params.push(`%${q}%`);
            searchSql = `AND u.username ILIKE $${params.length}`;
        }
        params.push(limit);

        const result = await pool.query(
            `SELECT
                u.id,
                u.username,
                u.avatar_url,
                last_msg.content AS last_message,
                last_msg.created_at AS last_message_at,
                COALESCE((
                    SELECT COUNT(*)::int
                    FROM messages m2
                    WHERE m2.sender_id = u.id
                      AND m2.receiver_id = $1
                      AND m2.is_read = FALSE
                ), 0) AS unread_count
             FROM users u
             LEFT JOIN LATERAL (
                SELECT m.content, m.created_at
                FROM messages m
                WHERE (m.sender_id = $1 AND m.receiver_id = u.id)
                   OR (m.sender_id = u.id AND m.receiver_id = $1)
                ORDER BY m.created_at DESC, m.id DESC
                LIMIT 1
             ) last_msg ON TRUE
             WHERE u.id != $1
               AND NOT EXISTS (
                   SELECT 1 FROM user_blocks ub
                   WHERE (ub.blocker_id = $1 AND ub.blocked_id = u.id)
                      OR (ub.blocker_id = u.id AND ub.blocked_id = $1)
               )
               ${searchSql}
             ORDER BY last_msg.created_at DESC NULLS LAST, u.username ASC
             LIMIT $${params.length}`,
            params
        );
        const rows = result.rows.map((row) => ({
            ...row,
            is_online: isUserOnline(row.id)
        }));
        res.json(rows);
    } catch (err) {
        next(err);
    }
});

router.get('/unread-count', authenticateToken, async (req, res, next) => {
    try {
        const result = await pool.query(
            `SELECT COUNT(*)::int AS unread_count
             FROM messages
             WHERE receiver_id = $1 AND is_read = FALSE`,
            [req.user.id]
        );
        res.json({ unreadCount: result.rows[0]?.unread_count || 0 });
    } catch (err) {
        next(err);
    }
});

router.put('/read/:userId', authenticateToken, validate({ params: historyParamsSchema }), async (req, res, next) => {
    const currentUserId = req.user.id;
    const otherUserId = req.validated.params.userId;

    try {
        await pool.query(
            `UPDATE messages
             SET is_read = TRUE
             WHERE sender_id = $2 AND receiver_id = $1 AND is_read = FALSE`,
            [currentUserId, otherUserId]
        );
        res.json({ markedRead: true });
    } catch (err) {
        next(err);
    }
});

router.get('/history/:userId', authenticateToken, validate({ params: historyParamsSchema, query: historyQuerySchema }), async (req, res, next) => {
    const currentUserId = req.user.id;
    const otherUserId = req.validated.params.userId;
    const { limit, before } = req.validated.query;

    try {
        await pool.query(
            `UPDATE messages
             SET is_read = TRUE
             WHERE sender_id = $2 AND receiver_id = $1 AND is_read = FALSE`,
            [currentUserId, otherUserId]
        );

        const params = [currentUserId, otherUserId, limit];
        let beforeSql = '';
        if (before) {
            params.push(before);
            beforeSql = `AND id < $${params.length}`;
        }

        const result = await pool.query(
            `SELECT * FROM (
                SELECT id, sender_id, receiver_id, content, created_at
                FROM messages
                WHERE ((sender_id = $1 AND receiver_id = $2)
                    OR (sender_id = $2 AND receiver_id = $1))
                  ${beforeSql}
                ORDER BY created_at DESC, id DESC
                LIMIT $3
             ) sub
             ORDER BY created_at ASC, id ASC`,
            params
        );
        const rows = result.rows.map((row) => ({
            ...row,
            is_online: isUserOnline(row.id)
        }));
        res.json(rows);
    } catch (err) {
        next(err);
    }
});

router.post('/send', authenticateToken, validate({ body: sendMessageSchema }), async (req, res, next) => {
    const { receiverId, content } = req.validated.body;
    const senderId = req.user.id;

    if (receiverId === senderId) {
        return next(new AppError(400, 'Kendinize mesaj gönderemezsiniz.'));
    }

    try {
        const userRes = await pool.query('SELECT id FROM users WHERE id = $1', [receiverId]);
        if (userRes.rows.length === 0) {
            return next(new AppError(404, 'Alıcı kullanıcı bulunamadı.'));
        }

        const blockRes = await pool.query(
            `SELECT id FROM user_blocks
             WHERE (blocker_id = $1 AND blocked_id = $2)
                OR (blocker_id = $2 AND blocked_id = $1)`,
            [senderId, receiverId]
        );
        if (blockRes.rows.length > 0) {
            return next(new AppError(403, 'Bu kullanıcıya mesaj gönderemezsiniz.'));
        }

        const result = await pool.query(
            `INSERT INTO messages (sender_id, receiver_id, content)
             VALUES ($1, $2, $3)
             RETURNING id, sender_id, receiver_id, content, created_at`,
            [senderId, receiverId, content]
        );
        const saved = result.rows[0];

        const io = req.app.get('io');
        emitToUser(io, receiverId, 'receive_message', {
            ...saved,
            sender_username: req.user.username
        });

        // Respect receiver's DM notification preference before sending Web Push
        let allowDmPush = true;
        try {
            const prefRes = await pool.query('SELECT notif_prefs FROM users WHERE id = $1', [receiverId]);
            const rawPrefs = prefRes.rows[0]?.notif_prefs;
            if (rawPrefs) {
                const parsed = JSON.parse(rawPrefs);
                if (parsed && typeof parsed === 'object' && parsed.dm === false) {
                    allowDmPush = false;
                }
            }
        } catch {
            // ignore invalid notif_prefs JSON and deliver push normally
        }

        if (allowDmPush) {
            const preview = content.length > 140 ? `${content.slice(0, 137)}...` : content;
            await sendPushToUser(pool, receiverId, {
                title: `u/${req.user.username} sana mesaj gönderdi`,
                body: preview,
                url: `/?dm=${senderId}&dmUser=${encodeURIComponent(req.user.username)}`,
                tag: `dm-${senderId}`,
                type: 'dm',
                data: {
                    senderId,
                    senderUsername: req.user.username,
                    messageId: saved.id
                }
            });
        }

        res.status(201).json(saved);
    } catch (err) {
        next(err);
    }
});

module.exports = router;
