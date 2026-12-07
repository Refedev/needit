const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../config/env');
const { parseCookies } = require('../utils/cookies');

function extractToken(req) {
    const authHeader = req.headers['authorization'];
    if (authHeader && typeof authHeader === 'string') {
        const parts = authHeader.split(' ');
        if (parts.length === 2 && parts[0].toLowerCase() === 'bearer' && parts[1].trim()) {
            return parts[1].trim();
        }
    }
    const cookies = parseCookies(req.headers?.cookie);
    return cookies.needit_token || null;
}

const authenticateToken = (req, res, next) => {
    const token = extractToken(req);
    if (!token) {
        return res.status(401).json({ error: 'Oturum açmanız gerekiyor.' });
    }

    jwt.verify(token, JWT_SECRET, (err, user) => {
        if (err) {
            return res.status(401).json({ error: 'Oturum geçersiz veya süresi dolmuş.' });
        }
        req.user = user;
        next();
    });
};

const optionalAuth = (req, _res, next) => {
    const token = extractToken(req);
    if (!token) {
        req.user = null;
        return next();
    }

    jwt.verify(token, JWT_SECRET, (err, user) => {
        req.user = err ? null : user;
        next();
    });
};

module.exports = {
    authenticateToken,
    optionalAuth,
    SECRET_KEY: JWT_SECRET
};
