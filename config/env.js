const crypto = require('crypto');
require('dotenv').config();

const NODE_ENV = process.env.NODE_ENV || 'development';
const PORT = Number(process.env.PORT) || 3000;
const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/needit';
const DEV_IN_MEMORY_DB = process.env.DEV_IN_MEMORY_DB === 'true' || NODE_ENV === 'test';
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';

function resolveJwtSecret() {
    const raw = process.env.JWT_SECRET;
    if (NODE_ENV === 'production') {
        if (!raw || raw.length < 32) {
            throw new Error('FATAL: JWT_SECRET environment variable must be set and at least 32 characters in production.');
        }
        return raw;
    }

    if (raw && raw.length >= 16) {
        return raw;
    }

    if (NODE_ENV !== 'test') {
        console.warn('[security] JWT_SECRET not set or too short; using ephemeral random development secret.');
    }
    return crypto.randomBytes(32).toString('hex');
}

const JWT_SECRET = resolveJwtSecret();

const CLOUDINARY_CONFIGURED = Boolean(
    process.env.CLOUDINARY_CLOUD_NAME &&
    process.env.CLOUDINARY_API_KEY &&
    process.env.CLOUDINARY_API_SECRET &&
    process.env.CLOUDINARY_CLOUD_NAME !== 'your_cloud_name'
);

module.exports = {
    PORT,
    NODE_ENV,
    DATABASE_URL,
    CORS_ORIGIN,
    DEV_IN_MEMORY_DB,
    JWT_SECRET,
    CLOUDINARY_CONFIGURED
};
