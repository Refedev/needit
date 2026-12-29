const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../config/env');
const { pool } = require('../db/database');
const { parseCookies } = require('../utils/cookies');

const onlineSocketsByUser = new Map();

function isUserOnline(userId) {
    const id = Number(userId);
    if (!Number.isSafeInteger(id) || id <= 0) return false;
    const set = onlineSocketsByUser.get(id);
    return Boolean(set && set.size > 0);
}

function getOnlineUserIds() {
    return Array.from(onlineSocketsByUser.keys());
}

function getCommunityViewerCount(io, slug) {
    if (!io || !slug) return 0;
    const room = io.sockets?.adapter?.rooms?.get(`community:${String(slug).toLowerCase()}`);
    return room ? room.size : 0;
}

function initSocket(httpServer, corsOptions) {
    const io = new Server(httpServer, {
        cors: corsOptions
    });

    io.use((socket, next) => {
        const rawAuth = socket.handshake.auth && socket.handshake.auth.token;
        const cookieToken = parseCookies(socket.handshake.headers?.cookie).needit_token;
        const token = (typeof rawAuth === 'string' && rawAuth) ? rawAuth : cookieToken;

        if (!token || typeof token !== 'string') {
            return next(new Error('Yetkisiz bağlantı'));
        }

        jwt.verify(token, JWT_SECRET, (err, decoded) => {
            if (err || !decoded || !decoded.id) {
                return next(new Error('Geçersiz oturum'));
            }
            socket.user = decoded;
            next();
        });
    });

    io.on('connection', (socket) => {
        const userId = Number(socket.user.id);
        socket.join(`user:${userId}`);

        let sockets = onlineSocketsByUser.get(userId);
        const wasOffline = !sockets || sockets.size === 0;
        if (!sockets) {
            sockets = new Set();
            onlineSocketsByUser.set(userId, sockets);
        }
        sockets.add(socket.id);
        if (wasOffline) {
            io.emit('presence_update', { user_id: userId, online: true });
        }

        socket.on('join_post', (postId) => {
            const id = Number(postId);
            if (Number.isSafeInteger(id) && id > 0) {
                socket.join(`post:${id}`);
            }
        });

        socket.on('leave_post', (postId) => {
            const id = Number(postId);
            if (Number.isSafeInteger(id) && id > 0) {
                socket.leave(`post:${id}`);
            }
        });

        socket.on('join_community', (slug) => {
            if (typeof slug === 'string' && /^[a-z0-9_]{2,32}$/i.test(slug.trim())) {
                socket.join(`community:${slug.trim().toLowerCase()}`);
            }
        });

        socket.on('leave_community', (slug) => {
            if (typeof slug === 'string' && /^[a-z0-9_]{2,32}$/i.test(slug.trim())) {
                socket.leave(`community:${slug.trim().toLowerCase()}`);
            }
        });

        socket.on('dm_typing', async (payload) => {
            try {
                const receiverId = Number(payload?.receiverId);
                if (!Number.isSafeInteger(receiverId) || receiverId <= 0 || receiverId === userId) {
                    return;
                }
                const blockRes = await pool.query(
                    `SELECT 1 FROM user_blocks
                     WHERE (blocker_id = $1 AND blocked_id = $2)
                        OR (blocker_id = $2 AND blocked_id = $1)
                     LIMIT 1`,
                    [userId, receiverId]
                );
                if (blockRes.rows.length > 0) return;

                const low = userId < receiverId ? userId : receiverId;
                const high = userId < receiverId ? receiverId : userId;
                const reqRes = await pool.query(
                    `SELECT requester_id, status FROM dm_requests
                     WHERE user_low = $1 AND user_high = $2
                     LIMIT 1`,
                    [low, high]
                );
                const reqRow = reqRes.rows[0];
                if (reqRow && (reqRow.status === 'rejected' || (reqRow.status === 'pending' && Number(reqRow.requester_id) === userId))) {
                    return;
                }

                emitToUser(io, receiverId, 'dm_typing', {
                    sender_id: userId,
                    sender_username: socket.user.username,
                    is_typing: Boolean(payload?.isTyping)
                });
            } catch {
                // ignore transient typing relay error
            }
        });

        socket.on('disconnect', () => {
            const cur = onlineSocketsByUser.get(userId);
            if (!cur) return;
            cur.delete(socket.id);
            if (cur.size === 0) {
                onlineSocketsByUser.delete(userId);
                io.emit('presence_update', { user_id: userId, online: false });
            }
        });
    });

    return io;
}

function emitToUser(io, userId, event, payload) {
    if (!io || !userId) return;
    io.to(`user:${userId}`).emit(event, payload);
}

function emitToPost(io, postId, event, payload) {
    if (!io || !postId) return;
    io.to(`post:${Number(postId)}`).emit(event, payload);
}

module.exports = {
    initSocket,
    emitToUser,
    emitToPost,
    isUserOnline,
    getOnlineUserIds,
    getCommunityViewerCount
};
