const express = require('express');
const { z } = require('zod');
const { pool } = require('../db/database');
const { authenticateToken, optionalAuth } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { grantExclusiveAward } = require('../config/awards');
const AppError = require('../utils/AppError');

const router = express.Router();

const communityNameParamSchema = z.object({
    name: z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^[a-z0-9_]{2,32}$/, 'Geçersiz topluluk adı.')
});

const listCommunitiesQuerySchema = z.object({
    q: z.string().trim().max(100).optional(),
    sort: z.enum(['popular', 'new']).default('popular'),
    limit: z.coerce.number().int().min(1).max(50).default(30)
});

const createCommunitySchema = z.object({
    name: z
        .string()
        .trim()
        .toLowerCase()
        .min(3, 'Topluluk kısa adı en az 3 karakter olmalıdır.')
        .max(24, 'Topluluk kısa adı en fazla 24 karakter olabilir.')
        .regex(/^[a-z0-9_]+$/, 'Topluluk kısa adı yalnızca küçük harf, rakam ve alt çizgi içerebilir.'),
    display_name: z
        .string()
        .trim()
        .min(3, 'Topluluk başlığı en az 3 karakter olmalıdır.')
        .max(64, 'Topluluk başlığı en fazla 64 karakter olabilir.'),
    description: z
        .string()
        .trim()
        .max(500, 'Açıklama en fazla 500 karakter olabilir.')
        .optional()
        .default(''),
    banner_color: z
        .string()
        .trim()
        .regex(/^#[0-9a-fA-F]{6}$/, 'Geçersiz renk kodu.')
        .optional()
        .default('#4a76a8')
});

router.get('/', optionalAuth, validate({ query: listCommunitiesQuerySchema }), async (req, res, next) => {
    const { q, sort, limit } = req.validated.query;
    const userId = req.user ? req.user.id : null;

    try {
        const params = [];
        let whereClause = '';
        if (q) {
            params.push(`%${q}%`);
            whereClause = `WHERE c.name ILIKE $1 OR c.display_name ILIKE $1 OR c.description ILIKE $1`;
        }

        const userIdx = params.length + 1;
        params.push(userId);
        const limitIdx = params.length + 1;
        params.push(limit);

        const orderBy = sort === 'new'
            ? 'c.created_at DESC'
            : 'member_count DESC, post_count DESC, c.id ASC';

        const sql = `
            SELECT
                c.id,
                c.name,
                c.display_name,
                c.description,
                c.banner_color,
                c.creator_id,
                c.created_at,
                COALESCE(cm_agg.member_count, 0)::int AS member_count,
                COALESCE(p_agg.post_count, 0)::int AS post_count,
                CASE WHEN $` + userIdx + `::int IS NOT NULL AND my_cm.user_id IS NOT NULL THEN TRUE ELSE FALSE END AS is_member
            FROM communities c
            LEFT JOIN (
                SELECT community_id, COUNT(*)::int AS member_count
                FROM community_members
                GROUP BY community_id
            ) cm_agg ON cm_agg.community_id = c.id
            LEFT JOIN (
                SELECT community_id, COUNT(*)::int AS post_count
                FROM posts
                WHERE community_id IS NOT NULL
                GROUP BY community_id
            ) p_agg ON p_agg.community_id = c.id
            LEFT JOIN community_members my_cm ON my_cm.community_id = c.id AND my_cm.user_id = $` + userIdx + `
            ${whereClause}
            ORDER BY ${orderBy}
            LIMIT $` + limitIdx;

        const result = await pool.query(sql, params);
        res.json(result.rows);
    } catch (err) {
        next(err);
    }
});

router.get('/my/list', authenticateToken, async (req, res, next) => {
    try {
        const result = await pool.query(
            `SELECT c.id, c.name, c.display_name, c.banner_color, cm.role
             FROM community_members cm
             JOIN communities c ON cm.community_id = c.id
             WHERE cm.user_id = $1
             ORDER BY c.display_name ASC`,
            [req.user.id]
        );
        res.json(result.rows);
    } catch (err) {
        next(err);
    }
});

router.get('/:name', optionalAuth, validate({ params: communityNameParamSchema }), async (req, res, next) => {
    const { name } = req.validated.params;
    const userId = req.user ? req.user.id : null;

    try {
        const result = await pool.query(
            `SELECT
                c.*,
                u.username AS creator_username,
                (SELECT COUNT(*)::int FROM community_members WHERE community_id = c.id) AS member_count,
                (SELECT COUNT(*)::int FROM posts WHERE community_id = c.id) AS post_count,
                (SELECT role FROM community_members WHERE community_id = c.id AND user_id = $2) AS user_role
             FROM communities c
             LEFT JOIN users u ON c.creator_id = u.id
             WHERE c.name = $1`,
            [name, userId]
        );
        const community = result.rows[0];
        if (!community) {
            return next(new AppError(404, 'Topluluk bulunamadı.'));
        }

        community.is_member = Boolean(community.user_role);
        res.json(community);
    } catch (err) {
        next(err);
    }
});

router.post('/', authenticateToken, validate({ body: createCommunitySchema }), async (req, res, next) => {
    const { name, display_name, description, banner_color } = req.validated.body;
    const userId = req.user.id;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const created = await client.query(
            `INSERT INTO communities (name, display_name, description, banner_color, creator_id)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING *`,
            [name, display_name, description, banner_color, userId]
        );
        const community = created.rows[0];

        await client.query(
            `INSERT INTO community_members (community_id, user_id, role)
             VALUES ($1, $2, 'admin')`,
            [community.id, userId]
        );

        await grantExclusiveAward(client, userId, 'Topluluk Kurucusu');
        await client.query('COMMIT');

        res.status(201).json({
            ...community,
            member_count: 1,
            post_count: 0,
            is_member: true,
            user_role: 'admin'
        });
    } catch (err) {
        await client.query('ROLLBACK');
        if (err && err.code === '23505') {
            return next(new AppError(409, 'Bu topluluk kısa adı zaten mevcut.'));
        }
        next(err);
    } finally {
        client.release();
    }
});

router.post('/:name/join', authenticateToken, validate({ params: communityNameParamSchema }), async (req, res, next) => {
    const { name } = req.validated.params;
    const userId = req.user.id;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const commRes = await client.query('SELECT id FROM communities WHERE name = $1', [name]);
        const community = commRes.rows[0];
        if (!community) {
            await client.query('ROLLBACK');
            return next(new AppError(404, 'Topluluk bulunamadı.'));
        }

        const existingRes = await client.query(
            'SELECT id FROM community_members WHERE community_id = $1 AND user_id = $2',
            [community.id, userId]
        );

        let joined;
        if (existingRes.rows.length > 0) {
            await client.query(
                'DELETE FROM community_members WHERE community_id = $1 AND user_id = $2',
                [community.id, userId]
            );
            joined = false;
        } else {
            await client.query(
                `INSERT INTO community_members (community_id, user_id, role)
                 VALUES ($1, $2, 'member')`,
                [community.id, userId]
            );
            joined = true;
        }

        const countRes = await client.query(
            'SELECT COUNT(*)::int AS member_count FROM community_members WHERE community_id = $1',
            [community.id]
        );
        await client.query('COMMIT');

        res.json({
            joined,
            member_count: countRes.rows[0].member_count
        });
    } catch (err) {
        await client.query('ROLLBACK');
        next(err);
    } finally {
        client.release();
    }
});

module.exports = router;
