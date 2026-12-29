const express = require('express');
const { z } = require('zod');
const { pool } = require('../db/database');
const { authenticateToken } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { emitToUser, isUserOnline } = require('../socket');
const { sendPushToUser } = require('../utils/webPush');
const { createNotification } = require('../utils/notifications');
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

function canonicalPair(a, b) {
    const idA = Number(a);
    const idB = Number(b);
    return idA < idB ? [idA, idB] : [idB, idA];
}

function deriveDmStatus({ isBlocked, isMutualFollow, reqStatus, requesterId, currentUserId }) {
    if (isBlocked) return 'blocked';
    if (isMutualFollow || reqStatus === 'accepted') return 'connected';
    if (reqStatus === 'pending') {
        return Number(requesterId) === Number(currentUserId) ? 'outgoing_request' : 'incoming_request';
    }
    if (reqStatus === 'rejected') {
        return Number(requesterId) === Number(currentUserId) ? 'rejected' : 'rejected_by_me';
    }
    return 'none';
}

async function getDmRelationship(queryable, currentUserId, otherUserId) {
    const [low, high] = canonicalPair(currentUserId, otherUserId);
    const [blockRes, followRes, reqRes] = await Promise.all([
        queryable.query(
            `SELECT 1 FROM user_blocks
             WHERE (blocker_id = $1 AND blocked_id = $2)
                OR (blocker_id = $2 AND blocked_id = $1)
             LIMIT 1`,
            [currentUserId, otherUserId]
        ),
        queryable.query(
            `SELECT follower_id, following_id FROM user_follows
             WHERE (follower_id = $1 AND following_id = $2)
                OR (follower_id = $2 AND following_id = $1)`,
            [currentUserId, otherUserId]
        ),
        queryable.query(
            `SELECT id, requester_id, status
             FROM dm_requests
             WHERE user_low = $1 AND user_high = $2
             LIMIT 1`,
            [low, high]
        )
    ]);

    const isBlocked = blockRes.rows.length > 0;
    const iFollow = followRes.rows.some(
        (r) => Number(r.follower_id) === Number(currentUserId) && Number(r.following_id) === Number(otherUserId)
    );
    const followsMe = followRes.rows.some(
        (r) => Number(r.follower_id) === Number(otherUserId) && Number(r.following_id) === Number(currentUserId)
    );
    const isMutualFollow = iFollow && followsMe;
    const reqRow = reqRes.rows[0] || null;
    const dmStatus = deriveDmStatus({
        isBlocked,
        isMutualFollow,
        reqStatus: reqRow?.status || null,
        requesterId: reqRow?.requester_id || null,
        currentUserId
    });

    return {
        low,
        high,
        isBlocked,
        iFollow,
        followsMe,
        isMutualFollow,
        reqRow,
        dm_status: dmStatus,
        requester_id: reqRow ? Number(reqRow.requester_id) : null,
        can_send: dmStatus === 'connected' || dmStatus === 'none',
        remaining_request_messages: dmStatus === 'none' ? 1 : 0
    };
}

router.get('/users', authenticateToken, validate({ query: dmUsersQuerySchema }), async (req, res, next) => {
    const { q, limit } = req.validated.query;
    const currentUserId = req.user.id;

    try {
        const params = [currentUserId];
        let filterSql;
        if (q) {
            params.push(`%${q}%`);
            filterSql = `AND u.username ILIKE $${params.length}`;
        } else {
            filterSql = `AND (
                (EXISTS (SELECT 1 FROM user_follows f1 WHERE f1.follower_id = $1 AND f1.following_id = u.id)
                 AND EXISTS (SELECT 1 FROM user_follows f2 WHERE f2.follower_id = u.id AND f2.following_id = $1))
                OR dr.status IN ('accepted', 'pending')
                OR (last_msg.created_at IS NOT NULL AND (dr.id IS NULL OR dr.status <> 'rejected'))
            )`;
        }
        params.push(limit);

        const result = await pool.query(
            `SELECT
                u.id,
                u.username,
                u.avatar_url,
                last_msg.content AS last_message,
                last_msg.created_at AS last_message_at,
                dr.status AS req_status,
                dr.requester_id AS req_requester_id,
                (EXISTS (SELECT 1 FROM user_follows f1 WHERE f1.follower_id = $1 AND f1.following_id = u.id)
                 AND EXISTS (SELECT 1 FROM user_follows f2 WHERE f2.follower_id = u.id AND f2.following_id = $1)) AS is_mutual_follow,
                COALESCE((
                    SELECT COUNT(*)::int
                    FROM messages m2
                    WHERE m2.sender_id = u.id
                      AND m2.receiver_id = $1
                      AND m2.is_read = FALSE
                ), 0) AS unread_count
             FROM users u
             LEFT JOIN dm_requests dr
               ON dr.user_low = LEAST($1::int, u.id)
              AND dr.user_high = GREATEST($1::int, u.id)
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
               ${filterSql}
             ORDER BY
                CASE WHEN dr.status = 'pending' AND dr.requester_id <> $1 THEN 0 ELSE 1 END,
                last_msg.created_at DESC NULLS LAST,
                u.username ASC
             LIMIT $${params.length}`,
            params
        );

        const rows = result.rows.map((row) => {
            const isMutualFollow = Boolean(row.is_mutual_follow);
            const dmStatus = deriveDmStatus({
                isBlocked: false,
                isMutualFollow,
                reqStatus: row.req_status || null,
                requesterId: row.req_requester_id || null,
                currentUserId
            });
            return {
                id: row.id,
                username: row.username,
                avatar_url: row.avatar_url,
                last_message: row.last_message,
                last_message_at: row.last_message_at,
                unread_count: Number(row.unread_count || 0),
                is_online: isUserOnline(row.id),
                is_mutual_follow: isMutualFollow,
                dm_status: dmStatus,
                requester_id: row.req_requester_id ? Number(row.req_requester_id) : null,
                can_send: dmStatus === 'connected' || dmStatus === 'none'
            };
        });
        res.json(rows);
    } catch (err) {
        next(err);
    }
});

router.get('/status/:userId', authenticateToken, validate({ params: historyParamsSchema }), async (req, res, next) => {
    const currentUserId = req.user.id;
    const otherUserId = req.validated.params.userId;

    if (currentUserId === otherUserId) {
        return next(new AppError(400, 'Kendiniz için mesaj durumu sorgulanamaz.'));
    }

    try {
        const userRes = await pool.query('SELECT id, username, avatar_url FROM users WHERE id = $1', [otherUserId]);
        const target = userRes.rows[0];
        if (!target) {
            return next(new AppError(404, 'Kullanıcı bulunamadı.'));
        }

        const rel = await getDmRelationship(pool, currentUserId, otherUserId);
        res.json({
            user_id: Number(target.id),
            username: target.username,
            avatar_url: target.avatar_url,
            is_online: isUserOnline(target.id),
            is_mutual_follow: rel.isMutualFollow,
            dm_status: rel.dm_status,
            requester_id: rel.requester_id,
            can_send: rel.can_send,
            remaining_request_messages: rel.remaining_request_messages
        });
    } catch (err) {
        next(err);
    }
});

router.post('/requests/:userId/accept', authenticateToken, validate({ params: historyParamsSchema }), async (req, res, next) => {
    const currentUserId = req.user.id;
    const otherUserId = req.validated.params.userId;

    if (currentUserId === otherUserId) {
        return next(new AppError(400, 'Geçersiz işlem.'));
    }

    try {
        const rel = await getDmRelationship(pool, currentUserId, otherUserId);
        if (rel.isBlocked) {
            return next(new AppError(403, 'Engellenen bir kullanıcının isteğini kabul edemezsiniz.'));
        }
        if (rel.dm_status === 'connected') {
            return res.json({ status: 'accepted', accepted: true });
        }
        if (!rel.reqRow || rel.reqRow.status !== 'pending' || Number(rel.reqRow.requester_id) !== otherUserId) {
            return next(new AppError(404, 'Kabul edilecek bekleyen bir mesaj isteği bulunamadı.'));
        }

        await pool.query(
            `UPDATE dm_requests SET status = 'accepted', updated_at = NOW() WHERE id = $1`,
            [rel.reqRow.id]
        );

        const io = req.app.get('io');
        emitToUser(io, otherUserId, 'dm_request_updated', {
            other_user_id: currentUserId,
            status: 'accepted',
            actor_username: req.user.username
        });
        emitToUser(io, currentUserId, 'dm_request_updated', {
            other_user_id: otherUserId,
            status: 'accepted',
            actor_username: req.user.username
        });

        try {
            await createNotification(pool, io, {
                userId: otherUserId,
                actorId: currentUserId,
                type: 'follow',
                message: `${req.user.username} mesaj isteğini kabul etti.`,
                url: `/?dm=${currentUserId}&dmUser=${encodeURIComponent(req.user.username)}`
            });
        } catch {
            // do not fail request acceptance if notification fails
        }

        res.json({ status: 'accepted', accepted: true });
    } catch (err) {
        next(err);
    }
});

router.post('/requests/:userId/reject', authenticateToken, validate({ params: historyParamsSchema }), async (req, res, next) => {
    const currentUserId = req.user.id;
    const otherUserId = req.validated.params.userId;

    if (currentUserId === otherUserId) {
        return next(new AppError(400, 'Geçersiz işlem.'));
    }

    try {
        const rel = await getDmRelationship(pool, currentUserId, otherUserId);
        if (!rel.reqRow || rel.reqRow.status !== 'pending' || Number(rel.reqRow.requester_id) !== otherUserId) {
            return next(new AppError(404, 'Reddedilecek bekleyen bir mesaj isteği bulunamadı.'));
        }

        await pool.query(
            `UPDATE dm_requests SET status = 'rejected', updated_at = NOW() WHERE id = $1`,
            [rel.reqRow.id]
        );
        await pool.query(
            `UPDATE messages SET is_read = TRUE
             WHERE sender_id = $2 AND receiver_id = $1 AND is_read = FALSE`,
            [currentUserId, otherUserId]
        );

        const io = req.app.get('io');
        emitToUser(io, otherUserId, 'dm_request_updated', {
            other_user_id: currentUserId,
            status: 'rejected',
            actor_username: req.user.username
        });
        emitToUser(io, currentUserId, 'dm_request_updated', {
            other_user_id: otherUserId,
            status: 'rejected',
            actor_username: req.user.username
        });

        res.json({ status: 'rejected', rejected: true });
    } catch (err) {
        next(err);
    }
});

router.get('/unread-count', authenticateToken, async (req, res, next) => {
    try {
        const result = await pool.query(
            `SELECT COUNT(*)::int AS unread_count
             FROM messages m
             LEFT JOIN dm_requests dr
               ON dr.user_low = LEAST($1::int, m.sender_id)
              AND dr.user_high = GREATEST($1::int, m.sender_id)
             WHERE m.receiver_id = $1
               AND m.is_read = FALSE
               AND (dr.id IS NULL OR dr.status <> 'rejected')`,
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

        const rel = await getDmRelationship(pool, senderId, receiverId);
        if (rel.dm_status === 'blocked') {
            return next(new AppError(403, 'Bu kullanıcıya mesaj gönderemezsiniz.'));
        }
        if (rel.dm_status === 'outgoing_request') {
            return next(new AppError(403, 'Mesaj isteğin henüz onaylanmadı. Karşı taraf kabul edene kadar en fazla 1 mesaj gönderebilirsin.'));
        }
        if (rel.dm_status === 'rejected') {
            return next(new AppError(403, 'Bu kullanıcı mesaj isteğini reddetti.'));
        }

        const io = req.app.get('io');
        let isNewRequest = false;
        let resultingStatus = 'connected';

        if (rel.dm_status === 'none') {
            await pool.query(
                `INSERT INTO dm_requests (user_low, user_high, requester_id, status, updated_at)
                 VALUES ($1, $2, $3, 'pending', NOW())
                 ON CONFLICT (user_low, user_high)
                 DO UPDATE SET requester_id = $3, status = 'pending', updated_at = NOW()`,
                [rel.low, rel.high, senderId]
            );
            isNewRequest = true;
            resultingStatus = 'outgoing_request';
        } else if ((rel.dm_status === 'incoming_request' || rel.dm_status === 'rejected_by_me') && rel.reqRow) {
            await pool.query(
                `UPDATE dm_requests SET status = 'accepted', updated_at = NOW() WHERE id = $1`,
                [rel.reqRow.id]
            );
            emitToUser(io, receiverId, 'dm_request_updated', {
                other_user_id: senderId,
                status: 'accepted',
                actor_username: req.user.username
            });
            resultingStatus = 'connected';
        }

        const result = await pool.query(
            `INSERT INTO messages (sender_id, receiver_id, content)
             VALUES ($1, $2, $3)
             RETURNING id, sender_id, receiver_id, content, created_at`,
            [senderId, receiverId, content]
        );
        const saved = result.rows[0];

        emitToUser(io, receiverId, 'receive_message', {
            ...saved,
            sender_username: req.user.username,
            is_request: isNewRequest,
            dm_status: isNewRequest ? 'incoming_request' : 'connected'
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
            const title = isNewRequest
                ? `u/${req.user.username} sana mesaj isteği gönderdi`
                : `u/${req.user.username} sana mesaj gönderdi`;
            await sendPushToUser(pool, receiverId, {
                title,
                body: preview,
                url: `/?dm=${senderId}&dmUser=${encodeURIComponent(req.user.username)}`,
                tag: `dm-${senderId}`,
                type: 'dm',
                data: {
                    senderId,
                    senderUsername: req.user.username,
                    messageId: saved.id,
                    isRequest: isNewRequest
                }
            });
        }

        res.status(201).json({
            ...saved,
            is_request: isNewRequest,
            dm_status: resultingStatus
        });
    } catch (err) {
        next(err);
    }
});

module.exports = router;
