const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const { pool } = require('../db/database');
const { JWT_SECRET, NODE_ENV, TURNSTILE_SECRET_KEY, APP_BASE_URL } = require('../config/env');
const { AWARD_CATALOG } = require('../config/awards');
const { uploadSingleAvatar, uploadBufferToCloudinary, deleteFromCloudinary } = require('../config/cloudinary');
const { authenticateToken, optionalAuth } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { validateAvatarUrl } = require('../utils/sanitize');
const { setAuthCookies, clearAuthCookies, parseCookies, setOAuthStateCookie, clearOAuthStateCookie } = require('../utils/cookies');
const { sendVerificationEmail, sendPasswordResetEmail, isEmailConfigured } = require('../utils/email');
const {
    getGoogleConfig,
    isGoogleConfigured,
    sanitizeNextPath,
    sanitizeGoogleAvatarUrl,
    buildGoogleAuthUrl,
    exchangeGoogleCode,
    generateUniqueUsername
} = require('../utils/googleOAuth');
const { computeEffectiveStreak } = require('../utils/retention');
const AppError = require('../utils/AppError');

const router = express.Router();

function resolveBaseUrl(req) {
    if (APP_BASE_URL) return APP_BASE_URL;
    return `${req.protocol}://${req.get('host')}`;
}

function resolveGoogleCallbackUrl(req) {
    const cfg = getGoogleConfig();
    if (cfg.callbackUrl) return cfg.callbackUrl;
    return `${resolveBaseUrl(req)}/api/auth/google/callback`;
}

async function createEmailToken(db, { userId, email, purpose, ttlHours }) {
    await db.query(
        'UPDATE email_tokens SET used_at = NOW() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL',
        [userId, purpose]
    );
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + ttlHours * 3600 * 1000);
    await db.query(
        `INSERT INTO email_tokens (user_id, email, purpose, token_hash, expires_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [userId, email, purpose, tokenHash, expiresAt.toISOString()]
    );
    return rawToken;
}

async function checkTokenCooldown(db, { userId, purpose, cooldownSec = 60 }) {
    const res = await db.query(
        `SELECT created_at
         FROM email_tokens
         WHERE user_id = $1 AND purpose = $2
         ORDER BY created_at DESC
         LIMIT 1`,
        [userId, purpose]
    );
    const last = res.rows[0]?.created_at;
    if (!last) return 0;
    const elapsedSec = Math.floor((Date.now() - new Date(last).getTime()) / 1000);
    return elapsedSec < cooldownSec ? cooldownSec - elapsedSec : 0;
}

const DEFAULT_NOTIF_PREFS = {
    upvote: true,
    comment: true,
    reply: true,
    award: true,
    follow: true,
    mention: true,
    dm: true
};

function parseNotifPrefs(raw) {
    if (!raw) return { ...DEFAULT_NOTIF_PREFS };
    try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_NOTIF_PREFS };
        const merged = { ...DEFAULT_NOTIF_PREFS };
        for (const key of Object.keys(DEFAULT_NOTIF_PREFS)) {
            if (typeof parsed[key] === 'boolean') merged[key] = parsed[key];
        }
        return merged;
    } catch {
        return { ...DEFAULT_NOTIF_PREFS };
    }
}

async function createRefreshToken(userId) {
    const rawToken = crypto.randomBytes(40).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    await pool.query(
        `INSERT INTO refresh_tokens (user_id, token_hash, expires_at)
         VALUES ($1, $2, NOW() + INTERVAL '30 days')`,
        [userId, tokenHash]
    );
    return rawToken;
}

async function verifyTurnstile(token, remoteIp) {
    if (!TURNSTILE_SECRET_KEY || NODE_ENV === 'test') return true;
    if (!token || typeof token !== 'string') return false;
    try {
        const form = new URLSearchParams();
        form.set('secret', TURNSTILE_SECRET_KEY);
        form.set('response', token);
        if (remoteIp) form.set('remoteip', String(remoteIp));
        const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
            method: 'POST',
            body: form,
            signal: AbortSignal.timeout(5000)
        });
        if (!res.ok) return false;
        const data = await res.json();
        return Boolean(data.success);
    } catch {
        return false;
    }
}

const registerSchema = z.object({
    username: z
        .string()
        .trim()
        .min(3, 'Kullanıcı adı en az 3 karakter olmalıdır.')
        .max(24, 'Kullanıcı adı en fazla 24 karakter olabilir.')
        .regex(/^[a-zA-Z0-9_]+$/, 'Kullanıcı adı yalnızca harf, rakam ve alt çizgi (_) içerebilir.'),
    email: z.preprocess(
        (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
        z.string().trim().toLowerCase().email('Geçerli bir e-posta adresi girin.').max(255).optional()
    ),
    password: z
        .string()
        .min(6, 'Şifre en az 6 karakter olmalıdır.')
        .max(128, 'Şifre en fazla 128 karakter olabilir.')
});

const verifyEmailSchema = z.object({
    token: z.string().trim().min(32, 'Geçersiz doğrulama anahtarı.').max(128)
});

const updateEmailSchema = z.object({
    email: z.string().trim().toLowerCase().email('Geçerli bir e-posta adresi girin.').max(255),
    password: z.string().min(1, 'Mevcut şifreniz gereklidir.')
});

const forgotPasswordSchema = z.object({
    email: z.string().trim().toLowerCase().email('Geçerli bir e-posta adresi girin.').max(255)
});

const resetPasswordSchema = z.object({
    token: z.string().trim().min(32, 'Geçersiz sıfırlama anahtarı.').max(128),
    newPassword: z
        .string()
        .min(6, 'Yeni şifre en az 6 karakter olmalıdır.')
        .max(128, 'Yeni şifre en fazla 128 karakter olabilir.')
});

const loginSchema = z.object({
    username: z.string().trim().min(1, 'Kullanıcı adı gereklidir.'),
    password: z.string().min(1, 'Şifre gereklidir.')
});

const changePasswordSchema = z.object({
    currentPassword: z.string().optional().default(''),
    newPassword: z
        .string()
        .min(6, 'Yeni şifre en az 6 karakter olmalıdır.')
        .max(128, 'Yeni şifre en fazla 128 karakter olabilir.')
});

const notifPrefsSchema = z.object({
    upvote: z.boolean().optional(),
    comment: z.boolean().optional(),
    reply: z.boolean().optional(),
    award: z.boolean().optional(),
    follow: z.boolean().optional(),
    mention: z.boolean().optional(),
    dm: z.boolean().optional()
});

const RESERVED_USERNAMES = new Set([
    'admin', 'administrator', 'root', 'system', 'support', 'needit',
    'moderator', 'mod', 'staff', 'official', 'me', 'login', 'register',
    'welcome', 'submit', 'search', 'api', 'settings', 'help'
]);

const onboardingSchema = z.object({
    username: z
        .string()
        .trim()
        .min(3, 'Kullanıcı adı en az 3 karakter olmalıdır.')
        .max(24, 'Kullanıcı adı en fazla 24 karakter olabilir.')
        .regex(/^[a-zA-Z0-9_]+$/, 'Kullanıcı adı yalnızca harf, rakam ve alt çizgi (_) içerebilir.'),
    bio: z
        .string()
        .trim()
        .max(300, 'Biyografi en fazla 300 karakter olabilir.')
        .optional()
        .default(''),
    communities: z
        .array(z.string().trim().toLowerCase().regex(/^[a-z0-9_]{2,32}$/))
        .max(15)
        .optional()
        .default([])
});

const starterCommunitiesSchema = z.object({
    communities: z.array(z.string().trim().min(1).max(60)).max(15).default([])
});

const deleteAccountSchema = z.object({
    password: z.string().min(1, 'Hesabı silmek için şifrenizi girmelisiniz.')
});

router.get('/providers', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
        google: isGoogleConfigured(),
        emailVerification: isEmailConfigured(),
        isDev: NODE_ENV !== 'production'
    });
});

router.get('/google', (req, res) => {
    if (!isGoogleConfigured()) {
        return res.redirect(302, '/login?oauth_error=not_configured');
    }

    const cfg = getGoogleConfig();
    const safeNext = sanitizeNextPath(req.query.next);
    const state = crypto.randomBytes(24).toString('hex');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

    const stateToken = jwt.sign(
        { purpose: 'google_oauth', state, codeVerifier, next: safeNext },
        JWT_SECRET,
        { expiresIn: '10m' }
    );

    setOAuthStateCookie(res, stateToken, { isProd: NODE_ENV === 'production' });
    const authUrl = buildGoogleAuthUrl({
        clientId: cfg.clientId,
        redirectUri: resolveGoogleCallbackUrl(req),
        state,
        codeChallenge
    });
    res.redirect(302, authUrl);
});

router.get('/google/callback', async (req, res) => {
    const isProd = NODE_ENV === 'production';
    clearOAuthStateCookie(res, { isProd });

    if (req.query.error) {
        return res.redirect(302, '/login?oauth_error=cancelled');
    }
    if (!isGoogleConfigured()) {
        return res.redirect(302, '/login?oauth_error=not_configured');
    }

    const cookies = parseCookies(req.headers?.cookie);
    const stateCookie = cookies.needit_oauth_state;
    let payload = null;
    if (stateCookie) {
        try {
            payload = jwt.verify(stateCookie, JWT_SECRET);
        } catch {
            payload = null;
        }
    }

    const queryState = typeof req.query.state === 'string' ? req.query.state : '';
    const stateValid = Boolean(
        payload &&
        payload.purpose === 'google_oauth' &&
        typeof payload.state === 'string' &&
        typeof payload.codeVerifier === 'string' &&
        queryState.length === payload.state.length &&
        queryState.length > 0 &&
        crypto.timingSafeEqual(Buffer.from(queryState), Buffer.from(payload.state))
    );

    if (!stateValid) {
        return res.redirect(302, '/login?oauth_error=invalid_state');
    }

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    if (!code || code.length > 2048) {
        return res.redirect(302, '/login?oauth_error=failed');
    }

    const cfg = getGoogleConfig();
    let profile;
    try {
        profile = await exchangeGoogleCode({
            code,
            codeVerifier: payload.codeVerifier,
            redirectUri: resolveGoogleCallbackUrl(req),
            clientId: cfg.clientId,
            clientSecret: cfg.clientSecret
        });
    } catch {
        return res.redirect(302, '/login?oauth_error=failed');
    }

    const sub = typeof profile?.sub === 'string' ? profile.sub.trim() : '';
    const email = typeof profile?.email === 'string' ? profile.email.trim().toLowerCase() : '';
    if (!sub || sub.length > 255 || !email || email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.redirect(302, '/login?oauth_error=failed');
    }

    if (profile?.email_verified !== true) {
        return res.redirect(302, '/login?oauth_error=unverified_google_email');
    }

    const safeAvatar = sanitizeGoogleAvatarUrl(profile.picture);

    let user = null;
    let errorRedirect = null;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const byGoogle = await client.query(
            'SELECT id, username, avatar_url FROM users WHERE google_id = $1 FOR UPDATE',
            [sub]
        );
        if (byGoogle.rows[0]) {
            user = byGoogle.rows[0];
            if (!user.avatar_url && safeAvatar) {
                await client.query('UPDATE users SET avatar_url = $1 WHERE id = $2', [safeAvatar, user.id]);
            }
        } else {
            const byEmail = await client.query(
                'SELECT id, username, email_verified, google_id, avatar_url FROM users WHERE LOWER(email) = LOWER($1) FOR UPDATE',
                [email]
            );
            const existing = byEmail.rows[0];
            if (existing) {
                if (!existing.email_verified) {
                    errorRedirect = 'unverified_account';
                } else if (existing.google_id && existing.google_id !== sub) {
                    errorRedirect = 'account_conflict';
                } else {
                    const updated = await client.query(
                        `UPDATE users
                         SET google_id = $1, avatar_url = COALESCE(avatar_url, $2)
                         WHERE id = $3
                         RETURNING id, username`,
                        [sub, safeAvatar, existing.id]
                    );
                    user = updated.rows[0];
                }
            } else {
                const randomHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
                for (let attempt = 0; attempt < 3; attempt += 1) {
                    const candidateUsername = await generateUniqueUsername(client, {
                        email,
                        givenName: profile.given_name,
                        name: profile.name
                    });
                    try {
                        const created = await client.query(
                            `INSERT INTO users (username, password, email, email_verified, email_verified_at, google_id, has_password, avatar_url, onboarding_completed)
                             VALUES ($1, $2, $3, TRUE, NOW(), $4, FALSE, $5, FALSE)
                             RETURNING id, username`,
                            [candidateUsername, randomHash, email, sub, safeAvatar]
                        );
                        user = created.rows[0];
                        break;
                    } catch (insertErr) {
                        if (insertErr && insertErr.code === '23505' && attempt < 2) {
                            continue;
                        }
                        throw insertErr;
                    }
                }
            }
        }

        if (errorRedirect || !user) {
            await client.query('ROLLBACK');
        } else {
            await client.query('COMMIT');
        }
    } catch {
        await client.query('ROLLBACK').catch(() => {});
        errorRedirect = errorRedirect || 'failed';
    } finally {
        client.release();
    }

    if (errorRedirect || !user) {
        return res.redirect(302, `/login?oauth_error=${errorRedirect || 'failed'}`);
    }

    try {
        const accessToken = jwt.sign(
            { id: user.id, username: user.username },
            JWT_SECRET,
            { expiresIn: '7d' }
        );
        const refreshToken = await createRefreshToken(user.id);
        setAuthCookies(res, { accessToken, refreshToken, isProd });
        const nextUrl = sanitizeNextPath(payload.next);
        return res.redirect(302, `/login?oauth=success&next=${encodeURIComponent(nextUrl)}`);
    } catch {
        return res.redirect(302, '/login?oauth_error=failed');
    }
});

router.post('/register', validate({ body: registerSchema }), async (req, res, next) => {
    const { username, email, password } = req.validated.body;
    try {
        const turnstileOk = await verifyTurnstile(req.body?.cf_turnstile_token, req.ip);
        if (!turnstileOk) {
            return next(new AppError(400, 'Bot doğrulaması başarısız oldu. Lütfen tekrar deneyin.'));
        }
        const hashedPassword = await bcrypt.hash(password, 10);
        const result = await pool.query(
            `INSERT INTO users (username, password, email, email_verified)
             VALUES ($1, $2, $3, FALSE)
             RETURNING id, username, email, email_verified`,
            [username, hashedPassword, email || null]
        );
        const created = result.rows[0];

        let verificationSent = false;
        let emailMode = null;
        if (created.email) {
            try {
                const rawToken = await createEmailToken(pool, {
                    userId: created.id,
                    email: created.email,
                    purpose: 'verify_email',
                    ttlHours: 24
                });
                const verifyUrl = `${resolveBaseUrl(req)}/verify-email?token=${encodeURIComponent(rawToken)}`;
                const sendRes = await sendVerificationEmail({
                    to: created.email,
                    username: created.username,
                    verifyUrl
                });
                verificationSent = true;
                emailMode = sendRes.mode;
            } catch {
                verificationSent = false;
            }
        }

        res.status(201).json({
            id: created.id,
            username: created.username,
            email: created.email || null,
            email_verified: Boolean(created.email_verified),
            verificationSent,
            emailMode
        });
    } catch (err) {
        if (err && err.code === '23505') {
            const isEmailConflict =
                (err.constraint && err.constraint.includes('email')) ||
                (err.message && err.message.includes('email'));
            if (isEmailConflict) {
                return next(new AppError(409, 'Bu e-posta adresi zaten kullanılıyor.'));
            }
            return next(new AppError(409, 'Bu kullanıcı adı zaten kullanılıyor.'));
        }
        next(err);
    }
});

router.post('/login', validate({ body: loginSchema }), async (req, res, next) => {
    const { username, password } = req.validated.body;
    try {
        const result = await pool.query(
            `SELECT id, username, email, email_verified, has_password, (google_id IS NOT NULL) AS google_linked,
                    onboarding_completed, password, karma, post_karma, comment_karma, coins, avatar_url,
                    streak_current, streak_longest, TO_CHAR(streak_last_active_date, 'YYYY-MM-DD') AS streak_last_active_date
             FROM users
             WHERE username = $1 OR LOWER(email) = LOWER($1)`,
            [username]
        );
        const user = result.rows[0];

        if (!user) {
            return next(new AppError(400, 'Kullanıcı adı veya şifre hatalı.'));
        }

        const validPassword = await bcrypt.compare(password, user.password);
        if (!validPassword) {
            return next(new AppError(400, 'Kullanıcı adı veya şifre hatalı.'));
        }

        const token = jwt.sign(
            { id: user.id, username: user.username },
            JWT_SECRET,
            { expiresIn: '7d' }
        );
        const refreshToken = await createRefreshToken(user.id);
        setAuthCookies(res, {
            accessToken: token,
            refreshToken,
            isProd: NODE_ENV === 'production'
        });

        const streak = computeEffectiveStreak(user);
        res.json({
            token,
            user: {
                id: user.id,
                username: user.username,
                email: user.email || null,
                email_verified: Boolean(user.email_verified),
                has_password: user.has_password !== false,
                google_linked: Boolean(user.google_linked),
                onboarding_completed: user.onboarding_completed !== false,
                karma: user.karma,
                post_karma: user.post_karma,
                comment_karma: user.comment_karma,
                coins: user.coins,
                avatar_url: user.avatar_url,
                streak,
                streak_current: streak.current,
                streak_longest: streak.longest,
                streak_active_today: streak.active_today
            }
        });
    } catch (err) {
        next(err);
    }
});

router.post('/refresh', async (req, res, next) => {
    const cookies = parseCookies(req.headers?.cookie);
    const rawRefresh = cookies.needit_refresh || req.body?.refreshToken;
    if (!rawRefresh || typeof rawRefresh !== 'string') {
        return next(new AppError(401, 'Yenileme anahtarı bulunamadı.'));
    }

    const tokenHash = crypto.createHash('sha256').update(rawRefresh).digest('hex');
    try {
        const rowRes = await pool.query(
            `SELECT rt.id AS refresh_id, rt.user_id, rt.revoked_at, rt.expires_at,
                    u.id, u.username, u.email, u.email_verified, u.has_password, (u.google_id IS NOT NULL) AS google_linked,
                    u.onboarding_completed, u.karma, u.post_karma, u.comment_karma, u.coins, u.avatar_url,
                    u.streak_current, u.streak_longest, TO_CHAR(u.streak_last_active_date, 'YYYY-MM-DD') AS streak_last_active_date
             FROM refresh_tokens rt
             JOIN users u ON u.id = rt.user_id
             WHERE rt.token_hash = $1`,
            [tokenHash]
        );
        const row = rowRes.rows[0];
        if (!row || row.revoked_at || new Date(row.expires_at).getTime() <= Date.now()) {
            clearAuthCookies(res, { isProd: NODE_ENV === 'production' });
            return next(new AppError(401, 'Oturum süresi doldu veya iptal edildi.'));
        }

        await pool.query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE id = $1', [row.refresh_id]);
        const nextRefresh = await createRefreshToken(row.user_id);
        const accessToken = jwt.sign(
            { id: row.id, username: row.username },
            JWT_SECRET,
            { expiresIn: '7d' }
        );
        setAuthCookies(res, {
            accessToken,
            refreshToken: nextRefresh,
            isProd: NODE_ENV === 'production'
        });

        const streak = computeEffectiveStreak(row);
        res.json({
            token: accessToken,
            user: {
                id: row.id,
                username: row.username,
                email: row.email || null,
                email_verified: Boolean(row.email_verified),
                has_password: row.has_password !== false,
                google_linked: Boolean(row.google_linked),
                onboarding_completed: row.onboarding_completed !== false,
                karma: row.karma,
                post_karma: row.post_karma,
                comment_karma: row.comment_karma,
                coins: row.coins,
                avatar_url: row.avatar_url,
                streak,
                streak_current: streak.current,
                streak_longest: streak.longest,
                streak_active_today: streak.active_today
            }
        });
    } catch (err) {
        next(err);
    }
});

router.post('/logout', async (req, res, next) => {
    try {
        const cookies = parseCookies(req.headers?.cookie);
        const rawRefresh = cookies.needit_refresh || req.body?.refreshToken;
        if (rawRefresh && typeof rawRefresh === 'string') {
            const tokenHash = crypto.createHash('sha256').update(rawRefresh).digest('hex');
            await pool.query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE token_hash = $1', [tokenHash]);
        }
        clearAuthCookies(res, { isProd: NODE_ENV === 'production' });
        res.json({ loggedOut: true });
    } catch (err) {
        next(err);
    }
});

router.get('/me/notif-prefs', authenticateToken, async (req, res, next) => {
    try {
        const result = await pool.query('SELECT notif_prefs FROM users WHERE id = $1', [req.user.id]);
        if (!result.rows[0]) return next(new AppError(401, 'Kullanıcı bulunamadı.'));
        res.json(parseNotifPrefs(result.rows[0].notif_prefs));
    } catch (err) {
        next(err);
    }
});

router.put('/me/notif-prefs', authenticateToken, validate({ body: notifPrefsSchema }), async (req, res, next) => {
    try {
        const curRes = await pool.query('SELECT notif_prefs FROM users WHERE id = $1', [req.user.id]);
        if (!curRes.rows[0]) return next(new AppError(401, 'Kullanıcı bulunamadı.'));
        const nextPrefs = {
            ...parseNotifPrefs(curRes.rows[0].notif_prefs),
            ...req.validated.body
        };
        await pool.query('UPDATE users SET notif_prefs = $1 WHERE id = $2', [JSON.stringify(nextPrefs), req.user.id]);
        res.json(nextPrefs);
    } catch (err) {
        next(err);
    }
});

router.delete('/me', authenticateToken, validate({ body: deleteAccountSchema }), async (req, res, next) => {
    const { password } = req.validated.body;
    try {
        const userRes = await pool.query('SELECT id, password FROM users WHERE id = $1', [req.user.id]);
        const user = userRes.rows[0];
        if (!user) return next(new AppError(401, 'Kullanıcı bulunamadı.'));

        const valid = await bcrypt.compare(password, user.password);
        if (!valid) {
            return next(new AppError(403, 'Şifre doğrulanamadı.'));
        }

        await pool.query('DELETE FROM users WHERE id = $1', [req.user.id]);
        clearAuthCookies(res, { isProd: NODE_ENV === 'production' });
        res.json({ deleted: true });
    } catch (err) {
        next(err);
    }
});

router.get('/username-available', optionalAuth, async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const raw = typeof req.query.username === 'string' ? req.query.username.trim() : '';

    if (raw.length < 3) {
        return res.json({ available: false, reason: 'En az 3 karakter olmalıdır.' });
    }
    if (raw.length > 24) {
        return res.json({ available: false, reason: 'En fazla 24 karakter olabilir.' });
    }
    if (!/^[a-zA-Z0-9_]+$/.test(raw)) {
        return res.json({ available: false, reason: 'Yalnızca harf, rakam ve alt çizgi (_) kullanabilirsiniz.' });
    }

    try {
        const existingRes = await pool.query(
            'SELECT id FROM users WHERE LOWER(username) = LOWER($1) LIMIT 1',
            [raw]
        );
        const existing = existingRes.rows[0];
        if (existing && req.user && existing.id === req.user.id) {
            return res.json({ available: true, isCurrent: true });
        }
        if (RESERVED_USERNAMES.has(raw.toLowerCase())) {
            return res.json({ available: false, reason: 'Bu kullanıcı adı sistem tarafından ayrılmış.' });
        }
        if (existing) {
            return res.json({ available: false, reason: 'Bu kullanıcı adı zaten alınmış.' });
        }
        return res.json({ available: true, isCurrent: false });
    } catch (err) {
        next(err);
    }
});

router.post('/onboarding', authenticateToken, validate({ body: onboardingSchema }), async (req, res, next) => {
    const { username, bio, communities } = req.validated.body;
    const uniqueSlugs = [...new Set(communities)];

    let updatedUser = null;
    let joinedCount = 0;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const curRes = await client.query(
            'SELECT id, username, onboarding_completed FROM users WHERE id = $1 FOR UPDATE',
            [req.user.id]
        );
        const current = curRes.rows[0];
        if (!current) {
            await client.query('ROLLBACK');
            return next(new AppError(401, 'Kullanıcı oturumu geçersiz.'));
        }
        if (current.onboarding_completed !== false) {
            await client.query('ROLLBACK');
            return next(new AppError(400, 'Karşılama adımı zaten tamamlanmış.'));
        }

        const isSameName = current.username.toLowerCase() === username.toLowerCase();
        if (RESERVED_USERNAMES.has(username.toLowerCase()) && !isSameName) {
            await client.query('ROLLBACK');
            return next(new AppError(400, 'Bu kullanıcı adı sistem tarafından ayrılmış.'));
        }

        const dupRes = await client.query(
            'SELECT id FROM users WHERE LOWER(username) = LOWER($1) AND id <> $2 LIMIT 1',
            [username, req.user.id]
        );
        if (dupRes.rows.length > 0) {
            await client.query('ROLLBACK');
            return next(new AppError(409, 'Bu kullanıcı adı zaten kullanılıyor.'));
        }

        const updRes = await client.query(
            `UPDATE users
             SET username = $1, bio = $2, onboarding_completed = TRUE
             WHERE id = $3
             RETURNING id, username, email, email_verified, has_password, (google_id IS NOT NULL) AS google_linked,
                       onboarding_completed, karma, post_karma, comment_karma, coins, avatar_url, bio`,
            [username, bio || '', req.user.id]
        );
        updatedUser = updRes.rows[0];

        if (uniqueSlugs.length > 0) {
            const placeholders = uniqueSlugs.map((_, i) => `$${i + 1}`).join(', ');
            const commRes = await client.query(
                `SELECT id FROM communities WHERE name IN (${placeholders})`,
                uniqueSlugs
            );
            for (const c of commRes.rows) {
                const ins = await client.query(
                    `INSERT INTO community_members (community_id, user_id, role)
                     VALUES ($1, $2, 'member')
                     ON CONFLICT (community_id, user_id) DO NOTHING`,
                    [c.id, req.user.id]
                );
                joinedCount += ins.rowCount || 0;
            }
        }

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        if (err && err.code === '23505') {
            return next(new AppError(409, 'Bu kullanıcı adı zaten kullanılıyor.'));
        }
        return next(err);
    } finally {
        client.release();
    }

    try {
        const accessToken = jwt.sign(
            { id: updatedUser.id, username: updatedUser.username },
            JWT_SECRET,
            { expiresIn: '7d' }
        );
        const refreshToken = await createRefreshToken(updatedUser.id);
        setAuthCookies(res, {
            accessToken,
            refreshToken,
            isProd: NODE_ENV === 'production'
        });

        res.json({
            token: accessToken,
            joinedCount,
            user: {
                id: updatedUser.id,
                username: updatedUser.username,
                email: updatedUser.email || null,
                email_verified: Boolean(updatedUser.email_verified),
                has_password: updatedUser.has_password !== false,
                google_linked: Boolean(updatedUser.google_linked),
                onboarding_completed: true,
                karma: updatedUser.karma,
                post_karma: updatedUser.post_karma,
                comment_karma: updatedUser.comment_karma,
                coins: updatedUser.coins,
                avatar_url: updatedUser.avatar_url,
                bio: updatedUser.bio || ''
            }
        });
    } catch (err) {
        next(err);
    }
});

router.post('/starter-communities', authenticateToken, validate({ body: starterCommunitiesSchema }), async (req, res, next) => {
    const uniqueSlugs = [...new Set(req.validated.body.communities.map((s) => s.toLowerCase()))];
    if (!uniqueSlugs.length) {
        return res.json({ joinedCount: 0 });
    }

    try {
        const placeholders = uniqueSlugs.map((_, i) => `$${i + 1}`).join(', ');
        const commRes = await pool.query(
            `SELECT id FROM communities WHERE LOWER(name) IN (${placeholders})`,
            uniqueSlugs
        );
        let joinedCount = 0;
        for (const c of commRes.rows) {
            const ins = await pool.query(
                `INSERT INTO community_members (community_id, user_id, role)
                 VALUES ($1, $2, 'member')
                 ON CONFLICT (community_id, user_id) DO NOTHING`,
                [c.id, req.user.id]
            );
            joinedCount += ins.rowCount || 0;
        }
        res.json({ joinedCount });
    } catch (err) {
        next(err);
    }
});

router.get('/me', authenticateToken, async (req, res, next) => {
    try {
        const result = await pool.query(
            `SELECT id, username, email, email_verified, has_password, (google_id IS NOT NULL) AS google_linked,
                    onboarding_completed, karma, post_karma, comment_karma, coins, avatar_url, avatar_config, bio, created_at,
                    streak_current, streak_longest, TO_CHAR(streak_last_active_date, 'YYYY-MM-DD') AS streak_last_active_date
             FROM users WHERE id = $1`,
            [req.user.id]
        );
        const user = result.rows[0];
        if (!user) {
            return next(new AppError(401, 'Kullanıcı oturumu geçersiz.'));
        }

        const awardsResult = await pool.query(
            'SELECT award_type FROM user_exclusive_awards WHERE user_id = $1 ORDER BY created_at ASC',
            [req.user.id]
        );
        const exclusiveAwards = awardsResult.rows.map((a) => a.award_type);
        const streak = computeEffectiveStreak(user);
        delete user.streak_last_active_date;

        res.json({
            ...user,
            email: user.email || null,
            email_verified: Boolean(user.email_verified),
            has_password: user.has_password !== false,
            google_linked: Boolean(user.google_linked),
            onboarding_completed: user.onboarding_completed !== false,
            streak,
            streak_current: streak.current,
            streak_longest: streak.longest,
            streak_active_today: streak.active_today,
            exclusiveAwards
        });
    } catch (err) {
        next(err);
    }
});

router.post('/verify-email', validate({ body: verifyEmailSchema }), async (req, res, next) => {
    const tokenHash = crypto.createHash('sha256').update(req.validated.body.token).digest('hex');
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const tokRes = await client.query(
            `SELECT et.*, u.email AS current_email
             FROM email_tokens et
             JOIN users u ON u.id = et.user_id
             WHERE et.token_hash = $1 AND et.purpose = 'verify_email'
             FOR UPDATE`,
            [tokenHash]
        );
        const tok = tokRes.rows[0];
        if (!tok || tok.used_at || new Date(tok.expires_at).getTime() <= Date.now()) {
            await client.query('ROLLBACK');
            return next(new AppError(400, 'Doğrulama bağlantısı geçersiz veya süresi dolmuş.'));
        }

        if (tok.current_email && tok.current_email.toLowerCase() !== tok.email.toLowerCase()) {
            await client.query('ROLLBACK');
            return next(new AppError(400, 'Bu doğrulama bağlantısı artık güncel e-posta adresinizle eşleşmiyor.'));
        }

        await client.query(
            `UPDATE users
             SET email = COALESCE(email, $1), email_verified = TRUE, email_verified_at = NOW()
             WHERE id = $2`,
            [tok.email, tok.user_id]
        );
        await client.query('UPDATE email_tokens SET used_at = NOW() WHERE id = $1', [tok.id]);
        await client.query('COMMIT');

        res.json({ verified: true, message: 'E-posta adresiniz başarıyla doğrulandı!' });
    } catch (err) {
        await client.query('ROLLBACK');
        next(err);
    } finally {
        client.release();
    }
});

router.post('/resend-verification', authenticateToken, async (req, res, next) => {
    try {
        const userRes = await pool.query(
            'SELECT id, username, email, email_verified FROM users WHERE id = $1',
            [req.user.id]
        );
        const user = userRes.rows[0];
        if (!user) return next(new AppError(401, 'Kullanıcı bulunamadı.'));
        if (!user.email) return next(new AppError(400, 'Hesabınızda kayıtlı bir e-posta adresi yok.'));
        if (user.email_verified) return next(new AppError(400, 'E-posta adresiniz zaten doğrulanmış.'));

        const waitSec = await checkTokenCooldown(pool, {
            userId: user.id,
            purpose: 'verify_email',
            cooldownSec: 60
        });
        if (waitSec > 0) {
            return next(new AppError(429, `Lütfen yeni doğrulama e-postası için ${waitSec} saniye bekleyin.`));
        }

        const rawToken = await createEmailToken(pool, {
            userId: user.id,
            email: user.email,
            purpose: 'verify_email',
            ttlHours: 24
        });
        const verifyUrl = `${resolveBaseUrl(req)}/verify-email?token=${encodeURIComponent(rawToken)}`;
        let sendRes;
        try {
            sendRes = await sendVerificationEmail({
                to: user.email,
                username: user.username,
                verifyUrl
            });
        } catch {
            return next(new AppError(502, 'E-posta gönderilemedi. Lütfen daha sonra tekrar deneyin.'));
        }

        res.json({
            sent: true,
            mode: sendRes.mode,
            message: isEmailConfigured()
                ? 'Doğrulama bağlantısı e-posta adresinize gönderildi.'
                : 'Geliştirme modu: Doğrulama bağlantısı sunucu konsoluna yazdırıldı.'
        });
    } catch (err) {
        next(err);
    }
});

router.put('/me/email', authenticateToken, validate({ body: updateEmailSchema }), async (req, res, next) => {
    const { email, password } = req.validated.body;
    try {
        const userRes = await pool.query('SELECT id, username, password FROM users WHERE id = $1', [req.user.id]);
        const user = userRes.rows[0];
        if (!user) return next(new AppError(401, 'Kullanıcı bulunamadı.'));

        const valid = await bcrypt.compare(password, user.password);
        if (!valid) return next(new AppError(403, 'Mevcut şifre hatalı.'));

        await pool.query(
            'UPDATE users SET email = $1, email_verified = FALSE, email_verified_at = NULL WHERE id = $2',
            [email, user.id]
        );

        let verificationSent = false;
        try {
            const rawToken = await createEmailToken(pool, {
                userId: user.id,
                email,
                purpose: 'verify_email',
                ttlHours: 24
            });
            const verifyUrl = `${resolveBaseUrl(req)}/verify-email?token=${encodeURIComponent(rawToken)}`;
            await sendVerificationEmail({ to: email, username: user.username, verifyUrl });
            verificationSent = true;
        } catch {
            verificationSent = false;
        }

        res.json({
            email,
            email_verified: false,
            verificationSent,
            message: 'E-posta adresiniz güncellendi. Doğrulama bağlantısı gönderildi.'
        });
    } catch (err) {
        if (err && err.code === '23505') {
            return next(new AppError(409, 'Bu e-posta adresi başka bir hesapta kullanılıyor.'));
        }
        next(err);
    }
});

router.post('/forgot-password', validate({ body: forgotPasswordSchema }), async (req, res) => {
    const { email } = req.validated.body;
    const genericMsg = 'Bu e-posta adresi sistemde kayıtlıysa şifre sıfırlama bağlantısı gönderildi.';

    try {
        const userRes = await pool.query(
            'SELECT id, username, email FROM users WHERE LOWER(email) = LOWER($1)',
            [email]
        );
        const user = userRes.rows[0];
        if (user) {
            const waitSec = await checkTokenCooldown(pool, {
                userId: user.id,
                purpose: 'reset_password',
                cooldownSec: 60
            });
            if (waitSec === 0) {
                const rawToken = await createEmailToken(pool, {
                    userId: user.id,
                    email: user.email,
                    purpose: 'reset_password',
                    ttlHours: 1
                });
                const resetUrl = `${resolveBaseUrl(req)}/reset-password?token=${encodeURIComponent(rawToken)}`;
                await sendPasswordResetEmail({
                    to: user.email,
                    username: user.username,
                    resetUrl
                }).catch(() => {});
            }
        }
    } catch {
        // Keep response uniform to avoid account enumeration
    }

    res.json({ message: genericMsg });
});

router.post('/reset-password', validate({ body: resetPasswordSchema }), async (req, res, next) => {
    const { token, newPassword } = req.validated.body;
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const tokRes = await client.query(
            `SELECT * FROM email_tokens
             WHERE token_hash = $1 AND purpose = 'reset_password'
             FOR UPDATE`,
            [tokenHash]
        );
        const tok = tokRes.rows[0];
        if (!tok || tok.used_at || new Date(tok.expires_at).getTime() <= Date.now()) {
            await client.query('ROLLBACK');
            return next(new AppError(400, 'Şifre sıfırlama bağlantısı geçersiz veya süresi dolmuş.'));
        }

        const hashed = await bcrypt.hash(newPassword, 10);
        await client.query('UPDATE users SET password = $1, has_password = TRUE WHERE id = $2', [hashed, tok.user_id]);
        await client.query('UPDATE email_tokens SET used_at = NOW() WHERE id = $1', [tok.id]);
        await client.query(
            'UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL',
            [tok.user_id]
        );
        await client.query('COMMIT');

        clearAuthCookies(res, { isProd: NODE_ENV === 'production' });
        res.json({
            reset: true,
            message: 'Şifreniz başarıyla sıfırlandı. Yeni şifrenizle giriş yapabilirsiniz.'
        });
    } catch (err) {
        await client.query('ROLLBACK');
        next(err);
    } finally {
        client.release();
    }
});

router.put('/password', authenticateToken, validate({ body: changePasswordSchema }), async (req, res, next) => {
    const { currentPassword, newPassword } = req.validated.body;
    try {
        const result = await pool.query('SELECT password, has_password FROM users WHERE id = $1', [req.user.id]);
        const user = result.rows[0];
        if (!user) {
            return next(new AppError(401, 'Kullanıcı bulunamadı.'));
        }

        const requiresCurrent = user.has_password !== false;
        if (requiresCurrent) {
            if (!currentPassword) {
                return next(new AppError(400, 'Mevcut şifre gereklidir.'));
            }
            const valid = await bcrypt.compare(currentPassword, user.password);
            if (!valid) {
                return next(new AppError(400, 'Mevcut şifre hatalı.'));
            }
        }

        const hashed = await bcrypt.hash(newPassword, 10);
        await pool.query('UPDATE users SET password = $1, has_password = TRUE WHERE id = $2', [hashed, req.user.id]);
        res.json({
            message: requiresCurrent ? 'Şifreniz güncellendi.' : 'Şifreniz oluşturuldu.',
            has_password: true
        });
    } catch (err) {
        next(err);
    }
});

router.get('/inventory', authenticateToken, async (req, res, next) => {
    try {
        const result = await pool.query(
            'SELECT award_type, count::int as count FROM user_inventory WHERE user_id = $1 AND count > 0',
            [req.user.id]
        );
        const items = result.rows.map((row) => ({
            ...row,
            icon: AWARD_CATALOG[row.award_type]?.icon || 'bi-trophy-fill',
            tier: AWARD_CATALOG[row.award_type]?.tier || 'gold',
            description: AWARD_CATALOG[row.award_type]?.description || ''
        }));
        res.json(items);
    } catch (err) {
        next(err);
    }
});

router.post('/avatar', authenticateToken, uploadSingleAvatar.single('avatar'), async (req, res, next) => {
    try {
        const existingRes = await pool.query('SELECT avatar_config FROM users WHERE id = $1', [req.user.id]);
        const existing = existingRes.rows[0];
        if (!existing) {
            return next(new AppError(401, 'Kullanıcı bulunamadı.'));
        }

        let prevConfig = null;
        if (existing.avatar_config) {
            try {
                prevConfig = JSON.parse(existing.avatar_config);
            } catch {
                prevConfig = null;
            }
        }

        let finalUrl = null;
        let finalConfig = null;

        if (req.file) {
            const uploaded = await uploadBufferToCloudinary(req.file, 'needit_avatars');
            finalUrl = uploaded.url;
            finalConfig = JSON.stringify({ uploadedPublicId: uploaded.publicId });
        } else {
            finalUrl = validateAvatarUrl(req.body?.avatarUrl);
            if (req.body?.config) {
                if (typeof req.body.config !== 'string' || req.body.config.length > 1000) {
                    return next(new AppError(400, 'Geçersiz avatar yapılandırması.'));
                }
                try {
                    const parsed = JSON.parse(req.body.config);
                    finalConfig = JSON.stringify(parsed);
                } catch {
                    return next(new AppError(400, 'Avatar yapılandırması geçerli JSON olmalıdır.'));
                }
            }
        }

        await pool.query(
            'UPDATE users SET avatar_url = $1, avatar_config = $2 WHERE id = $3',
            [finalUrl, finalConfig, req.user.id]
        );

        if (prevConfig && prevConfig.uploadedPublicId) {
            await deleteFromCloudinary(prevConfig.uploadedPublicId, 'image');
        }

        res.json({ message: 'Avatar güncellendi.', avatar_url: finalUrl });
    } catch (err) {
        next(err);
    }
});

module.exports = router;
