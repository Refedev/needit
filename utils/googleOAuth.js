const crypto = require('crypto');
const { NODE_ENV } = require('../config/env');

let testExchangeMock = null;

function getGoogleConfig() {
    return {
        clientId: (process.env.GOOGLE_CLIENT_ID || '').trim(),
        clientSecret: (process.env.GOOGLE_CLIENT_SECRET || '').trim(),
        callbackUrl: (process.env.GOOGLE_CALLBACK_URL || '').trim()
    };
}

function isGoogleConfigured() {
    const cfg = getGoogleConfig();
    return Boolean(cfg.clientId && cfg.clientSecret);
}

function sanitizeNextPath(raw) {
    if (typeof raw !== 'string') return '/';
    const trimmed = raw.trim();
    if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return '/';
    if (trimmed.includes('\\') || /[\r\n]/.test(trimmed)) return '/';
    return trimmed;
}

function sanitizeGoogleAvatarUrl(raw) {
    if (typeof raw !== 'string' || !raw || raw.length > 1000) return null;
    try {
        const parsed = new URL(raw);
        if (parsed.protocol !== 'https:') return null;
        if (!/^lh\d*\.googleusercontent\.com$/i.test(parsed.hostname)) return null;
        return parsed.toString();
    } catch {
        return null;
    }
}

function buildGoogleAuthUrl({ clientId, redirectUri, state, codeChallenge }) {
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'openid email profile');
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('prompt', 'select_account');
    return url.toString();
}

function setGoogleExchangeMock(fn) {
    if (process.env.NODE_ENV !== 'test' && NODE_ENV !== 'test') return;
    testExchangeMock = typeof fn === 'function' ? fn : null;
}

async function exchangeGoogleCode({ code, codeVerifier, redirectUri, clientId, clientSecret }) {
    if ((process.env.NODE_ENV === 'test' || NODE_ENV === 'test') && testExchangeMock) {
        return await testExchangeMock({ code, codeVerifier, redirectUri, clientId, clientSecret });
    }

    const form = new URLSearchParams();
    form.set('code', code);
    form.set('client_id', clientId);
    form.set('client_secret', clientSecret);
    form.set('redirect_uri', redirectUri);
    form.set('code_verifier', codeVerifier);
    form.set('grant_type', 'authorization_code');

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form,
        signal: AbortSignal.timeout(8000)
    });

    if (!tokenRes.ok) {
        throw new Error(`Google token exchange failed (${tokenRes.status})`);
    }

    const tokenData = await tokenRes.json();
    if (!tokenData || typeof tokenData.access_token !== 'string' || !tokenData.access_token) {
        throw new Error('Google access_token missing');
    }

    const userInfoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        method: 'GET',
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
        signal: AbortSignal.timeout(8000)
    });

    if (!userInfoRes.ok) {
        throw new Error(`Google userinfo failed (${userInfoRes.status})`);
    }

    return await userInfoRes.json();
}

function transliterateToUsernameBase({ email, givenName, name }) {
    const raw = (givenName || name || (email ? String(email).split('@')[0] : '') || '').trim();
    const trMap = {
        'ğ': 'g', 'Ğ': 'g',
        'ü': 'u', 'Ü': 'u',
        'ş': 's', 'Ş': 's',
        'ı': 'i', 'İ': 'i',
        'ö': 'o', 'Ö': 'o',
        'ç': 'c', 'Ç': 'c'
    };
    const mapped = raw.replace(/[ğĞüÜşŞıİöÖçÇ]/g, (ch) => trMap[ch] || ch);
    const ascii = mapped
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_+|_+$/g, '');

    let base = ascii.slice(0, 18);
    if (base.length < 3) {
        const prefix = base ? `user_${base}` : `user_${crypto.randomBytes(2).toString('hex')}`;
        base = prefix.slice(0, 18);
    }
    return base;
}

async function generateUniqueUsername(db, { email, givenName, name }) {
    const base = transliterateToUsernameBase({ email, givenName, name });

    const candidates = [base];
    for (let i = 1; i <= 5; i += 1) {
        candidates.push(`${base.slice(0, 21)}_${i}`);
    }
    for (let i = 0; i < 6; i += 1) {
        const suffix = crypto.randomBytes(2).toString('hex');
        candidates.push(`${base.slice(0, 19)}_${suffix}`);
    }

    for (const candidate of candidates) {
        if (!/^[a-zA-Z0-9_]{3,24}$/.test(candidate)) continue;
        const exists = await db.query(
            'SELECT 1 FROM users WHERE LOWER(username) = LOWER($1) LIMIT 1',
            [candidate]
        );
        if (exists.rows.length === 0) {
            return candidate;
        }
    }

    return `user_${crypto.randomBytes(6).toString('hex')}`;
}

module.exports = {
    getGoogleConfig,
    isGoogleConfigured,
    sanitizeNextPath,
    sanitizeGoogleAvatarUrl,
    buildGoogleAuthUrl,
    setGoogleExchangeMock,
    exchangeGoogleCode,
    generateUniqueUsername
};
