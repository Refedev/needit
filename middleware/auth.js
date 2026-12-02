const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../config/env');

function extractBearerToken(req) {
    const authHeader = req.headers['authorization'];
    if (!authHeader || typeof authHeader !== 'string') return null;
    const parts = authHeader.split(' ');
    if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') return null;
    return parts[1].trim() || null;
}

const authenticateToken = (req, res, next) => {
    const token = extractBearerToken(req);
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
    const token = extractBearerToken(req);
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
