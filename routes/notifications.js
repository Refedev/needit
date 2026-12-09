const express = require('express');
const { z } = require('zod');
const { pool } = require('../db/database');
const { authenticateToken } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { isPushConfigured, getVapidPublicKey, sendPushToUser } = require('../utils/webPush');

const router = express.Router();

const markReadSchema = z.object({
    id: z.coerce.number().int().positive().optional()
});

const pushSubscribeSchema = z.object({
    endpoint: z.string().trim().url('Geçersiz push uç noktası.').max(2048),
    keys: z.object({
        p256dh: z.string().trim().min(10, 'Geçersiz p256dh anahtarı.').max(512),
        auth: z.string().trim().min(6, 'Geçersiz auth anahtarı.').max(256)
    })
});

const pushUnsubscribeSchema = z.object({
    endpoint: z.string().trim().url('Geçersiz push uç noktası.').max(2048).optional()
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

router.get('/push/vapid-key', (_req, res) => {
    res.json({
        enabled: isPushConfigured(),
        publicKey: getVapidPublicKey()
    });
});

router.get('/push/status', authenticateToken, async (req, res, next) => {
    try {
        const subRes = await pool.query(
            'SELECT COUNT(*)::int AS count FROM push_subscriptions WHERE user_id = $1',
            [req.user.id]
        );
        res.json({
            enabled: isPushConfigured(),
            publicKey: getVapidPublicKey(),
            subscriptionCount: subRes.rows[0]?.count || 0
        });
    } catch (err) {
        next(err);
    }
});

router.post('/push/subscribe', authenticateToken, validate({ body: pushSubscribeSchema }), async (req, res, next) => {
    const { endpoint, keys } = req.validated.body;
    const userAgent = String(req.headers['user-agent'] || '').slice(0, 300);
    try {
        await pool.query(
            `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, last_used_at)
             VALUES ($1, $2, $3, $4, $5, NOW())
             ON CONFLICT (endpoint) DO UPDATE
             SET user_id = EXCLUDED.user_id,
                 p256dh = EXCLUDED.p256dh,
                 auth = EXCLUDED.auth,
                 user_agent = EXCLUDED.user_agent,
                 last_used_at = NOW()`,
            [req.user.id, endpoint, keys.p256dh, keys.auth, userAgent]
        );
        res.status(201).json({ subscribed: true });
    } catch (err) {
        next(err);
    }
});

router.post('/push/unsubscribe', authenticateToken, validate({ body: pushUnsubscribeSchema }), async (req, res, next) => {
    const { endpoint } = req.validated.body;
    try {
        if (endpoint) {
            await pool.query(
                'DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2',
                [req.user.id, endpoint]
            );
        } else {
            await pool.query(
                'DELETE FROM push_subscriptions WHERE user_id = $1',
                [req.user.id]
            );
        }
        res.json({ subscribed: false });
    } catch (err) {
        next(err);
    }
});

router.post('/push/test', authenticateToken, async (req, res, next) => {
    try {
        const result = await sendPushToUser(pool, req.user.id, {
            title: 'Needit Test Bildirimi',
            body: 'Anlık push bildirimleri bu cihazda sorunsuz çalışıyor!',
            url: '/settings?tab=notifications',
            tag: 'needit-test',
            type: 'test'
        });
        res.json(result);
    } catch (err) {
        next(err);
    }
});

module.exports = router;
