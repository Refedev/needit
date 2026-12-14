const crypto = require('crypto');
require('dotenv').config();

const NODE_ENV = process.env.NODE_ENV || 'development';
const PORT = Number(process.env.PORT) || 3000;
const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/needit';
const DEV_IN_MEMORY_DB = process.env.DEV_IN_MEMORY_DB === 'true' || NODE_ENV === 'test';
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';

function resolveTrustProxy() {
    const raw = process.env.TRUST_PROXY;
    if (raw === undefined || raw.trim() === '') return 1;
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'false' || normalized === '0') return false;
    if (normalized === 'true') return 1;
    const asNumber = Number(normalized);
    if (Number.isInteger(asNumber) && asNumber >= 1) return asNumber;
    return raw.trim();
}

const TRUST_PROXY = resolveTrustProxy();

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

const TURNSTILE_SITE_KEY = (process.env.TURNSTILE_SITE_KEY || '').trim();
const TURNSTILE_SECRET_KEY = (process.env.TURNSTILE_SECRET_KEY || '').trim();
const RESEND_API_KEY = (process.env.RESEND_API_KEY || '').trim();
const EMAIL_FROM = (process.env.EMAIL_FROM || 'Needit <onboarding@resend.dev>').trim();
const APP_BASE_URL = (process.env.APP_BASE_URL || '').trim().replace(/\/+$/, '');
const GOOGLE_CLIENT_ID = (process.env.GOOGLE_CLIENT_ID || '').trim();
const GOOGLE_CLIENT_SECRET = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
const GOOGLE_CALLBACK_URL = (process.env.GOOGLE_CALLBACK_URL || '').trim();
function parseNonNegativeInt(raw, fallback) {
    if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : fallback;
}

function getCommunityCreationPolicy() {
    return {
        minKarma: parseNonNegativeInt(process.env.COMMUNITY_MIN_KARMA, 50),
        minAccountAgeDays: parseNonNegativeInt(process.env.COMMUNITY_MIN_ACCOUNT_AGE_DAYS, 7)
    };
}

const VAPID_PUBLIC_KEY = (process.env.VAPID_PUBLIC_KEY || '').trim();
const VAPID_PRIVATE_KEY = (process.env.VAPID_PRIVATE_KEY || '').trim();
const VAPID_SUBJECT = (process.env.VAPID_SUBJECT || 'mailto:noreply@needit.local').trim();

module.exports = {
    PORT,
    NODE_ENV,
    DATABASE_URL,
    CORS_ORIGIN,
    TRUST_PROXY,
    DEV_IN_MEMORY_DB,
    JWT_SECRET,
    CLOUDINARY_CONFIGURED,
    TURNSTILE_SITE_KEY,
    TURNSTILE_SECRET_KEY,
    RESEND_API_KEY,
    EMAIL_FROM,
    APP_BASE_URL,
    GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET,
    GOOGLE_CALLBACK_URL,
    VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY,
    VAPID_SUBJECT,
    getCommunityCreationPolicy
};
