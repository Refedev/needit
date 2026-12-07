const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const { pool } = require('../db/database');
const { JWT_SECRET, NODE_ENV, TURNSTILE_SECRET_KEY } = require('../config/env');
const { AWARD_CATALOG } = require('../config/awards');
const { uploadSingleAvatar, uploadBufferToCloudinary, deleteFromCloudinary } = require('../config/cloudinary');
const { authenticateToken } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { validateAvatarUrl } = require('../utils/sanitize');
const { setAuthCookies, clearAuthCookies, parseCookies } = require('../utils/cookies');
const AppError = require('../utils/AppError');

const router = express.Router();

const DEFAULT_NOTIF_PREFS = {
    upvote: true,
    comment: true,
    reply: true,
    award: true,
    follow: true,
    mention: true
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
    password: z
        .string()
        .min(6, 'Şifre en az 6 karakter olmalıdır.')
        .max(128, 'Şifre en fazla 128 karakter olabilir.')
});

const loginSchema = z.object({
    username: z.string().trim().min(1, 'Kullanıcı adı gereklidir.'),
    password: z.string().min(1, 'Şifre gereklidir.')
});

const changePasswordSchema = z.object({
    currentPassword: z.string().min(1, 'Mevcut şifre gereklidir.'),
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
    mention: z.boolean().optional()
});

const deleteAccountSchema = z.object({
    password: z.string().min(1, 'Hesabı silmek için şifrenizi girmelisiniz.')
});

router.post('/register', validate({ body: registerSchema }), async (req, res, next) => {
    const { username, password } = req.validated.body;
    try {
        const turnstileOk = await verifyTurnstile(req.body?.cf_turnstile_token, req.ip);
        if (!turnstileOk) {
            return next(new AppError(400, 'Bot doğrulaması başarısız oldu. Lütfen tekrar deneyin.'));
        }
        const hashedPassword = await bcrypt.hash(password, 10);
        const result = await pool.query(
            'INSERT INTO users (username, password) VALUES ($1, $2) RETURNING id, username',
            [username, hashedPassword]
        );
        res.status(201).json(result.rows[0]);
    } catch (err) {
        if (err && err.code === '23505') {
            return next(new AppError(409, 'Bu kullanıcı adı zaten kullanılıyor.'));
        }
        next(err);
    }
});

router.post('/login', validate({ body: loginSchema }), async (req, res, next) => {
    const { username, password } = req.validated.body;
    try {
        const result = await pool.query(
            'SELECT id, username, password, karma, post_karma, comment_karma, coins, avatar_url FROM users WHERE username = $1',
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

        res.json({
            token,
            user: {
                id: user.id,
                username: user.username,
                karma: user.karma,
                post_karma: user.post_karma,
                comment_karma: user.comment_karma,
                coins: user.coins,
                avatar_url: user.avatar_url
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
                    u.id, u.username, u.karma, u.post_karma, u.comment_karma, u.coins, u.avatar_url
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

        res.json({
            token: accessToken,
            user: {
                id: row.id,
                username: row.username,
                karma: row.karma,
                post_karma: row.post_karma,
                comment_karma: row.comment_karma,
                coins: row.coins,
                avatar_url: row.avatar_url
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

router.get('/me', authenticateToken, async (req, res, next) => {
    try {
        const result = await pool.query(
            'SELECT id, username, karma, post_karma, comment_karma, coins, avatar_url, avatar_config, bio, created_at FROM users WHERE id = $1',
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

        res.json({ ...user, exclusiveAwards });
    } catch (err) {
        next(err);
    }
});

router.put('/password', authenticateToken, validate({ body: changePasswordSchema }), async (req, res, next) => {
    const { currentPassword, newPassword } = req.validated.body;
    try {
        const result = await pool.query('SELECT password FROM users WHERE id = $1', [req.user.id]);
        const user = result.rows[0];
        if (!user) {
            return next(new AppError(401, 'Kullanıcı bulunamadı.'));
        }

        const valid = await bcrypt.compare(currentPassword, user.password);
        if (!valid) {
            return next(new AppError(400, 'Mevcut şifre hatalı.'));
        }

        const hashed = await bcrypt.hash(newPassword, 10);
        await pool.query('UPDATE users SET password = $1 WHERE id = $2', [hashed, req.user.id]);
        res.json({ message: 'Şifreniz güncellendi.' });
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
