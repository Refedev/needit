const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const { pool } = require('../db/database');
const { JWT_SECRET } = require('../config/env');
const { AWARD_CATALOG } = require('../config/awards');
const { uploadSingleAvatar, uploadBufferToCloudinary, deleteFromCloudinary } = require('../config/cloudinary');
const { authenticateToken } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { validateAvatarUrl } = require('../utils/sanitize');
const AppError = require('../utils/AppError');

const router = express.Router();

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

router.post('/register', validate({ body: registerSchema }), async (req, res, next) => {
    const { username, password } = req.validated.body;
    try {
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
            'SELECT id, username, password, karma, avatar_url FROM users WHERE username = $1',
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

        res.json({
            token,
            user: {
                id: user.id,
                username: user.username,
                karma: user.karma,
                avatar_url: user.avatar_url
            }
        });
    } catch (err) {
        next(err);
    }
});

router.get('/me', authenticateToken, async (req, res, next) => {
    try {
        const result = await pool.query(
            'SELECT id, username, karma, avatar_url, avatar_config, bio, created_at FROM users WHERE id = $1',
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
            icon: AWARD_CATALOG[row.award_type]?.icon || '🏆',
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
