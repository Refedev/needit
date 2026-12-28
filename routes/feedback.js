const express = require('express');
const { z } = require('zod');
const { pool } = require('../db/database');
const { authenticateToken, optionalAuth } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { stripHtml } = require('../utils/sanitize');
const AppError = require('../utils/AppError');

const router = express.Router();

function sanitizePageUrl(raw) {
    if (raw === undefined || raw === null) return null;
    const trimmed = String(raw).trim();
    if (!trimmed) return null;
    if (trimmed.length > 300) {
        throw new AppError(400, 'Sayfa adresi en fazla 300 karakter olabilir.');
    }
    if (/[\r\n\\]/.test(trimmed)) {
        throw new AppError(400, 'Geçersiz sayfa adresi.');
    }
    if (trimmed.startsWith('/')) {
        if (trimmed.startsWith('//')) {
            throw new AppError(400, 'Geçersiz sayfa adresi.');
        }
        return trimmed;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw new AppError(400, 'Geçersiz sayfa adresi.');
        }
        return parsed.toString();
    } catch (err) {
        if (err instanceof AppError) throw err;
        throw new AppError(400, 'Geçersiz sayfa adresi.');
    }
}

const listQuerySchema = z.object({
    category: z.enum(['all', 'bug', 'feature', 'ux', 'other']).default('all'),
    status: z.enum(['all', 'open', 'reviewing', 'planned', 'completed']).default('all'),
    sort: z.enum(['new', 'top']).default('new'),
    limit: z.coerce.number().int().min(1).max(50).default(30)
});

const updateStatusSchema = z.object({
    status: z.enum(['open', 'reviewing', 'planned', 'completed'])
});

async function isUserModeratorAnywhere(userId) {
    if (!userId) return false;
    const modRes = await pool.query(
        `SELECT 1 FROM community_members
         WHERE user_id = $1 AND role IN ('admin', 'moderator')
         LIMIT 1`,
        [userId]
    );
    return modRes.rows.length > 0;
}

const createFeedbackSchema = z.object({
    category: z.enum(['bug', 'feature', 'ux', 'other']).default('bug'),
    title: z
        .string()
        .trim()
        .min(3, 'Başlık en az 3 karakter olmalıdır.')
        .max(120, 'Başlık en fazla 120 karakter olabilir.'),
    message: z
        .string()
        .trim()
        .min(5, 'Açıklama en az 5 karakter olmalıdır.')
        .max(2000, 'Açıklama en fazla 2000 karakter olabilir.'),
    page_url: z.string().trim().max(300).optional().default(''),
    rating: z
        .union([z.coerce.number().int().min(1).max(5), z.null(), z.literal('')])
        .optional()
        .transform((v) => (v === '' || v === undefined ? null : v)),
    author_name: z.string().trim().max(64).optional().default('')
});

const idParamSchema = z.object({
    id: z.coerce.number().int().positive('Geçersiz geri bildirim ID.')
});

function formatFeedbackRow(row, currentUserId, canManageAll = false) {
    return {
        id: row.id,
        user_id: row.user_id,
        author_username: row.username || row.author_name || 'Misafir',
        author_avatar: row.avatar_url || null,
        is_guest: row.user_id === null,
        category: row.category,
        title: row.title,
        message: row.message,
        page_url: row.page_url || null,
        rating: row.rating === null || row.rating === undefined ? null : Number(row.rating),
        status: row.status || 'open',
        created_at: row.created_at,
        vote_count: Number(row.vote_count || 0),
        user_voted: Boolean(row.user_voted),
        can_delete: Boolean(currentUserId && row.user_id === currentUserId),
        can_manage_status: Boolean(currentUserId && (canManageAll || row.user_id === currentUserId))
    };
}

router.get('/', optionalAuth, validate({ query: listQuerySchema }), async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const { category, status, sort, limit } = req.validated.query;
    const userId = req.user ? req.user.id : null;

    try {
        const [statsRes, statusRes, canManageAll] = await Promise.all([
            pool.query('SELECT category, COUNT(*)::int AS count FROM feedback_items GROUP BY category'),
            pool.query('SELECT status, COUNT(*)::int AS count FROM feedback_items GROUP BY status'),
            isUserModeratorAnywhere(userId)
        ]);
        const stats = { total: 0, bug: 0, feature: 0, ux: 0, other: 0 };
        for (const r of statsRes.rows) {
            const c = Number(r.count || 0);
            stats.total += c;
            if (Object.prototype.hasOwnProperty.call(stats, r.category)) {
                stats[r.category] = c;
            }
        }
        const statusStats = { open: 0, reviewing: 0, planned: 0, completed: 0 };
        for (const r of statusRes.rows) {
            const key = r.status || 'open';
            if (Object.prototype.hasOwnProperty.call(statusStats, key)) {
                statusStats[key] = Number(r.count || 0);
            }
        }

        const params = [];
        const conditions = [];
        if (category !== 'all') {
            params.push(category);
            conditions.push(`f.category = $${params.length}`);
        }
        if (status !== 'all') {
            params.push(status);
            conditions.push(`f.status = $${params.length}`);
        }
        const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const userIdx = params.length + 1;
        const limitIdx = params.length + 2;
        params.push(userId, limit);

        const orderBy = sort === 'top'
            ? 'vote_count DESC, f.created_at DESC'
            : 'f.created_at DESC';

        const listRes = await pool.query(
            `SELECT
                f.*,
                u.username,
                u.avatar_url,
                COALESCE(fv.vote_count, 0)::int AS vote_count,
                CASE WHEN $${userIdx}::int IS NOT NULL AND my_fv.id IS NOT NULL THEN TRUE ELSE FALSE END AS user_voted
             FROM feedback_items f
             LEFT JOIN users u ON u.id = f.user_id
             LEFT JOIN (
                SELECT feedback_id, COUNT(*)::int AS vote_count
                FROM feedback_votes
                GROUP BY feedback_id
             ) fv ON fv.feedback_id = f.id
             LEFT JOIN feedback_votes my_fv ON my_fv.feedback_id = f.id AND my_fv.user_id = $${userIdx}
             ${whereClause}
             ORDER BY ${orderBy}
             LIMIT $${limitIdx}`,
            params
        );

        res.json({
            items: listRes.rows.map((r) => formatFeedbackRow(r, userId, canManageAll)),
            stats,
            statusStats
        });
    } catch (err) {
        next(err);
    }
});

router.post('/', optionalAuth, validate({ body: createFeedbackSchema }), async (req, res, next) => {
    const { category, title: rawTitle, message: rawMessage, page_url, rating, author_name } = req.validated.body;
    const userId = req.user ? req.user.id : null;

    try {
        const title = stripHtml(rawTitle).trim();
        const message = stripHtml(rawMessage).trim();
        if (title.length < 3) {
            return next(new AppError(400, 'Başlık en az 3 karakter olmalıdır.'));
        }
        if (message.length < 5) {
            return next(new AppError(400, 'Açıklama en az 5 karakter olmalıdır.'));
        }

        const safePageUrl = sanitizePageUrl(page_url);
        const guestName = userId ? null : (stripHtml(author_name || '').trim() || 'Misafir');

        const insertRes = await pool.query(
            `INSERT INTO feedback_items (user_id, author_name, category, title, message, page_url, rating)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             RETURNING *`,
            [userId, guestName, category, title, message, safePageUrl, rating]
        );
        const inserted = insertRes.rows[0];

        let username = null;
        let avatar_url = null;
        if (userId) {
            const uRes = await pool.query('SELECT username, avatar_url FROM users WHERE id = $1', [userId]);
            username = uRes.rows[0]?.username || null;
            avatar_url = uRes.rows[0]?.avatar_url || null;
        }

        res.status(201).json(formatFeedbackRow({
            ...inserted,
            username,
            avatar_url,
            vote_count: 0,
            user_voted: false
        }, userId));
    } catch (err) {
        next(err);
    }
});

router.post('/:id/vote', authenticateToken, validate({ params: idParamSchema }), async (req, res, next) => {
    const { id } = req.validated.params;
    const userId = req.user.id;

    try {
        const exists = await pool.query('SELECT id FROM feedback_items WHERE id = $1', [id]);
        if (!exists.rows[0]) {
            return next(new AppError(404, 'Geri bildirim bulunamadı.'));
        }

        const delRes = await pool.query(
            'DELETE FROM feedback_votes WHERE feedback_id = $1 AND user_id = $2 RETURNING id',
            [id, userId]
        );
        let voted;
        if (delRes.rows.length > 0) {
            voted = false;
        } else {
            await pool.query(
                `INSERT INTO feedback_votes (feedback_id, user_id)
                 VALUES ($1, $2)
                 ON CONFLICT (feedback_id, user_id) DO NOTHING`,
                [id, userId]
            );
            voted = true;
        }

        const cntRes = await pool.query(
            'SELECT COUNT(*)::int AS vote_count FROM feedback_votes WHERE feedback_id = $1',
            [id]
        );
        res.json({
            voted,
            vote_count: Number(cntRes.rows[0]?.vote_count || 0)
        });
    } catch (err) {
        next(err);
    }
});

router.patch('/:id/status', authenticateToken, validate({ params: idParamSchema, body: updateStatusSchema }), async (req, res, next) => {
    const { id } = req.validated.params;
    const { status } = req.validated.body;

    try {
        const rowRes = await pool.query('SELECT id, user_id FROM feedback_items WHERE id = $1', [id]);
        const row = rowRes.rows[0];
        if (!row) {
            return next(new AppError(404, 'Geri bildirim bulunamadı.'));
        }
        const canManage = row.user_id === req.user.id || await isUserModeratorAnywhere(req.user.id);
        if (!canManage) {
            return next(new AppError(403, 'Bu geri bildirimin durumunu güncelleme yetkiniz yok.'));
        }
        await pool.query('UPDATE feedback_items SET status = $1 WHERE id = $2', [status, id]);
        res.json({ id, status });
    } catch (err) {
        next(err);
    }
});

router.delete('/:id', authenticateToken, validate({ params: idParamSchema }), async (req, res, next) => {
    const { id } = req.validated.params;
    try {
        const rowRes = await pool.query('SELECT id, user_id FROM feedback_items WHERE id = $1', [id]);
        const row = rowRes.rows[0];
        if (!row) {
            return next(new AppError(404, 'Geri bildirim bulunamadı.'));
        }
        if (row.user_id !== req.user.id) {
            return next(new AppError(403, 'Yalnızca kendi geri bildiriminizi silebilirsiniz.'));
        }
        await pool.query('DELETE FROM feedback_items WHERE id = $1', [id]);
        res.json({ deleted: true });
    } catch (err) {
        next(err);
    }
});

module.exports = router;
