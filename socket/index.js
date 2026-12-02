const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../config/env');

function initSocket(httpServer, corsOptions) {
    const io = new Server(httpServer, {
        cors: corsOptions
    });

    io.use((socket, next) => {
        const token = socket.handshake.auth && socket.handshake.auth.token;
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
        const room = `user:${socket.user.id}`;
        socket.join(room);
    });

    return io;
}

function emitToUser(io, userId, event, payload) {
    if (!io || !userId) return;
    io.to(`user:${userId}`).emit(event, payload);
}

module.exports = {
    initSocket,
    emitToUser
};
