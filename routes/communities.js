const express = require('express');
const { z } = require('zod');
const { pool } = require('../db/database');
const { authenticateToken, optionalAuth } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { grantExclusiveAward } = require('../config/awards');
const { uploadSingleAvatar, uploadBufferToCloudinary } = require('../config/cloudinary');
const { logModAction } = require('../utils/modLog');
const { getOnlineUserIds, getCommunityViewerCount } = require('../socket');
const { getCommunityCreationPolicy } = require('../config/env');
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

const ruleSchema = z.object({
    title: z.string().trim().min(2).max(100),
    description: z.string().trim().max(300).optional().default('')
});

const updateCommunitySchema = z.object({
    display_name: z.string().trim().min(3).max(64).optional(),
    description: z.string().trim().max(500).optional(),
    banner_color: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    rules: z.array(ruleSchema).max(15).optional(),
    wiki_content: z.string().max(30000).optional()
});

const flairSchema = z.object({
    label: z.string().trim().min(1, 'Flair etiketi gereklidir.').max(40, 'Flair en fazla 40 karakter olabilir.'),
    bg_color: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, 'Geçersiz arka plan rengi.').default('#3b76f6'),
    text_color: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, 'Geçersiz yazı rengi.').default('#ffffff'),
    kind: z.enum(['post', 'user']).default('post')
});

const flairDeleteParamsSchema = z.object({
    name: communityNameParamSchema.shape.name,
    flairId: z.coerce.number().int().positive()
});

const myFlairSchema = z.object({
    user_flair: z.string().trim().max(50, 'Flair en fazla 50 karakter olabilir.').nullable().optional()
});

const moderatorActionSchema = z.object({
    username: z.string().trim().min(3).max(24),
    action: z.enum(['add', 'remove']).default('add')
});

const banUserSchema = z.object({
    username: z.string().trim().min(3).max(24),
    reason: z.string().trim().max(300).optional().default('')
});

const resolveReportSchema = z.object({
    status: z.enum(['resolved', 'dismissed']),
    action: z.enum(['none', 'remove']).optional().default('none')
});

const banParamsSchema = z.object({
    name: communityNameParamSchema.shape.name,
    userId: z.coerce.number().int().positive()
});

const reportParamsSchema = z.object({
    name: communityNameParamSchema.shape.name,
    reportId: z.coerce.number().int().positive()
});

function parseRules(raw) {
    if (!raw) return [];
    if (Array.isArray(raw)) return raw;
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

async function requireCommunityMod(communityName, userId, { adminOnly = false } = {}) {
    const commRes = await pool.query('SELECT * FROM communities WHERE name = $1', [communityName]);
    const community = commRes.rows[0];
    if (!community) {
        throw new AppError(404, 'Topluluk bulunamadı.');
    }

    const memberRes = await pool.query(
        'SELECT role FROM community_members WHERE community_id = $1 AND user_id = $2',
        [community.id, userId]
    );
    const role = memberRes.rows[0]?.role || null;
    if (adminOnly) {
        if (role !== 'admin') throw new AppError(403, 'Bu işlem için topluluk yöneticisi yetkisi gereklidir.');
    } else if (role !== 'admin' && role !== 'moderator') {
        throw new AppError(403, 'Bu işlem için moderatör yetkisi gereklidir.');
    }

    return { community, role };
}

router.get('/', optionalAuth, validate({ query: listCommunitiesQuerySchema }), async (req, res, next) => {
    const { q, sort, limit } = req.validated.query;
    const userId = req.user ? req.user.id : null;

    try {
        const filterParams = [];
        let whereClause = '';
        if (q) {
            filterParams.push(`%${q}%`);
            whereClause = `WHERE c.name ILIKE $1 OR c.display_name ILIKE $1 OR c.description ILIKE $1`;
        }

        const userIdx = filterParams.length + 1;
        const limitIdx = filterParams.length + 2;
        const params = [...filterParams, userId, limit];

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
                c.icon_url,
                c.banner_url,
                c.creator_id,
                c.created_at,
                COALESCE(cm_agg.member_count, 0)::int AS member_count,
                COALESCE(p_agg.post_count, 0)::int AS post_count,
                CASE WHEN $${userIdx}::int IS NOT NULL AND my_cm.user_id IS NOT NULL THEN TRUE ELSE FALSE END AS is_member,
                CASE WHEN $${userIdx}::int IS NOT NULL AND my_mute.user_id IS NOT NULL THEN TRUE ELSE FALSE END AS is_muted
            FROM communities c
            LEFT JOIN (
                SELECT community_id, COUNT(*)::int AS member_count
                FROM community_members
                GROUP BY community_id
            ) cm_agg ON cm_agg.community_id = c.id
            LEFT JOIN (
                SELECT community_id, COUNT(*)::int AS post_count
                FROM posts
                WHERE community_id IS NOT NULL AND is_removed = FALSE
                GROUP BY community_id
            ) p_agg ON p_agg.community_id = c.id
            LEFT JOIN community_members my_cm ON my_cm.community_id = c.id AND my_cm.user_id = $${userIdx}
            LEFT JOIN muted_communities my_mute ON my_mute.community_id = c.id AND my_mute.user_id = $${userIdx}
            ${whereClause}
            ORDER BY ${orderBy}
            LIMIT $${limitIdx}`;

        const result = await pool.query(sql, params);
        res.json(result.rows);
    } catch (err) {
        next(err);
    }
});

router.get('/my/list', authenticateToken, async (req, res, next) => {
    try {
        const result = await pool.query(
            `SELECT c.id, c.name, c.display_name, c.banner_color, c.icon_url, cm.role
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

const RESERVED_COMMUNITY_SLUGS = new Set([
    'all', 'popular', 'subscribed', 'available', 'eligibility', 'mod', 'my', 'create', 'new', 'admin'
]);

async function evaluateCommunityEligibility(queryable, userId) {
    const userRes = await queryable.query(
        'SELECT karma, created_at FROM users WHERE id = $1',
        [userId]
    );
    const row = userRes.rows[0];
    if (!row) {
        throw new AppError(404, 'Kullanıcı bulunamadı.');
    }

    const { minKarma, minAccountAgeDays } = getCommunityCreationPolicy();
    const karma = Number(row.karma) || 0;
    const createdMs = row.created_at ? new Date(row.created_at).getTime() : Date.now();
    const accountAgeDays = Number.isFinite(createdMs)
        ? Math.max(0, Math.floor((Date.now() - createdMs) / 86400000))
        : 0;

    const karmaOk = karma >= minKarma;
    const ageOk = accountAgeDays >= minAccountAgeDays;
    return {
        eligible: karmaOk && ageOk,
        karma,
        minKarma,
        karmaOk,
        karmaRemaining: Math.max(0, minKarma - karma),
        accountAgeDays,
        minAccountAgeDays,
        ageOk,
        daysRemaining: Math.max(0, minAccountAgeDays - accountAgeDays)
    };
}

router.get('/available', async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const raw = typeof req.query.name === 'string' ? req.query.name.trim().toLowerCase() : '';

    if (raw.length < 3) {
        return res.json({ available: false, reason: 'Kısa ad en az 3 karakter olmalıdır.' });
    }
    if (raw.length > 24) {
        return res.json({ available: false, reason: 'Kısa ad en fazla 24 karakter olabilir.' });
    }
    if (!/^[a-z0-9_]+$/.test(raw)) {
        return res.json({ available: false, reason: 'Yalnızca küçük harf, rakam ve alt çizgi (_) kullanılabilir.' });
    }
    if (RESERVED_COMMUNITY_SLUGS.has(raw)) {
        return res.json({ available: false, reason: 'Bu topluluk adı sistem tarafından ayrılmış.' });
    }

    try {
        const exists = await pool.query('SELECT 1 FROM communities WHERE name = $1 LIMIT 1', [raw]);
        if (exists.rows.length > 0) {
            return res.json({ available: false, reason: 'Bu topluluk adı zaten kullanılıyor.' });
        }
        return res.json({ available: true });
    } catch (err) {
        next(err);
    }
});

router.get('/eligibility', authenticateToken, async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    try {
        const result = await evaluateCommunityEligibility(pool, req.user.id);
        res.json(result);
    } catch (err) {
        next(err);
    }
});

const modQueueQuerySchema = z.object({
    status: z.enum(['open', 'all']).default('open')
});

router.get('/mod/queue', authenticateToken, validate({ query: modQueueQuerySchema }), async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const { status } = req.validated.query;
    const userId = req.user.id;

    try {
        const managedRes = await pool.query(
            `SELECT community_id FROM community_members
             WHERE user_id = $1 AND role IN ('admin', 'moderator')`,
            [userId]
        );
        const commIds = managedRes.rows.map((r) => Number(r.community_id));
        if (!commIds.length) {
            return res.json({ managedCount: 0, openCount: 0, reports: [] });
        }

        const statusFilter = status === 'open' ? `AND r.status = 'open'` : '';
        const [reportsRes, openCountRes] = await Promise.all([
            pool.query(
                `SELECT r.id, r.target_type, r.target_id, r.reason, r.status, r.created_at, r.resolved_at,
                        rep.username AS reporter_username,
                        c.name AS community_name,
                        c.display_name AS community_display_name,
                        c.banner_color AS community_banner_color,
                        p.id AS post_id,
                        p.title AS post_title,
                        p.is_removed AS post_is_removed,
                        cm.content AS comment_content,
                        cm.is_deleted AS comment_is_deleted,
                        COALESCE(author_c.username, author_p.username) AS target_author
                 FROM reports r
                 JOIN users rep ON r.reporter_id = rep.id
                 LEFT JOIN comments cm ON r.target_type = 'comment' AND r.target_id = cm.id
                 LEFT JOIN posts p ON (r.target_type = 'post' AND r.target_id = p.id) OR (r.target_type = 'comment' AND cm.post_id = p.id)
                 JOIN communities c ON p.community_id = c.id
                 LEFT JOIN users author_p ON p.user_id = author_p.id
                 LEFT JOIN users author_c ON cm.user_id = author_c.id
                 WHERE p.community_id = ANY($1::int[]) ${statusFilter}
                 ORDER BY CASE WHEN r.status = 'open' THEN 0 ELSE 1 END, r.created_at DESC
                 LIMIT 80`,
                [commIds]
            ),
            pool.query(
                `SELECT COUNT(*)::int AS open_count
                 FROM reports r
                 LEFT JOIN comments cm ON r.target_type = 'comment' AND r.target_id = cm.id
                 LEFT JOIN posts p ON (r.target_type = 'post' AND r.target_id = p.id) OR (r.target_type = 'comment' AND cm.post_id = p.id)
                 WHERE p.community_id = ANY($1::int[]) AND r.status = 'open'`,
                [commIds]
            )
        ]);

        res.json({
            managedCount: commIds.length,
            openCount: Number(openCountRes.rows[0]?.open_count || 0),
            reports: reportsRes.rows
        });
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
                (SELECT COUNT(*)::int FROM posts WHERE community_id = c.id AND is_removed = FALSE) AS post_count,
                (SELECT role FROM community_members WHERE community_id = c.id AND user_id = $2) AS user_role,
                (SELECT user_flair FROM community_members WHERE community_id = c.id AND user_id = $2) AS user_flair,
                CASE WHEN $2::int IS NOT NULL AND EXISTS(SELECT 1 FROM muted_communities WHERE community_id = c.id AND user_id = $2) THEN TRUE ELSE FALSE END AS is_muted,
                CASE WHEN $2::int IS NOT NULL AND EXISTS(SELECT 1 FROM community_bans WHERE community_id = c.id AND user_id = $2) THEN TRUE ELSE FALSE END AS is_banned
             FROM communities c
             LEFT JOIN users u ON c.creator_id = u.id
             WHERE c.name = $1`,
            [name, userId]
        );
        const community = result.rows[0];
        if (!community) {
            return next(new AppError(404, 'Topluluk bulunamadı.'));
        }

        const [modsRes, flairsRes] = await Promise.all([
            pool.query(
                `SELECT u.id, u.username, u.avatar_url, cm.role
                 FROM community_members cm
                 JOIN users u ON cm.user_id = u.id
                 WHERE cm.community_id = $1 AND cm.role IN ('admin', 'moderator')
                 ORDER BY CASE WHEN cm.role = 'admin' THEN 0 ELSE 1 END, u.username ASC`,
                [community.id]
            ),
            pool.query(
                `SELECT id, label, bg_color, text_color, kind, created_at
                 FROM community_flairs
                 WHERE community_id = $1
                 ORDER BY kind ASC, label ASC`,
                [community.id]
            )
        ]);

        const onlineIds = getOnlineUserIds();
        let memberOnlineCount = 0;
        if (onlineIds.length > 0) {
            const onRes = await pool.query(
                `SELECT COUNT(*)::int AS cnt FROM community_members WHERE community_id = $1 AND user_id = ANY($2::int[])`,
                [community.id, onlineIds]
            );
            memberOnlineCount = onRes.rows[0]?.cnt || 0;
        }
        const roomCount = getCommunityViewerCount(req.app.get('io'), name);

        community.is_member = Boolean(community.user_role);
        community.rules = parseRules(community.rules);
        community.moderators = modsRes.rows;
        community.flairs = flairsRes.rows;
        community.online_count = Math.max(memberOnlineCount, roomCount);
        res.json(community);
    } catch (err) {
        next(err);
    }
});

router.post('/', authenticateToken, validate({ body: createCommunitySchema }), async (req, res, next) => {
    const { name, display_name, description, banner_color } = req.validated.body;
    const userId = req.user.id;

    if (RESERVED_COMMUNITY_SLUGS.has(name)) {
        return next(new AppError(400, 'Bu topluluk kısa adı sistem tarafından ayrılmış.'));
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const eligibility = await evaluateCommunityEligibility(client, userId);
        if (!eligibility.eligible) {
            const reasons = [];
            if (!eligibility.karmaOk) {
                reasons.push(`en az ${eligibility.minKarma} karma (mevcut: ${eligibility.karma})`);
            }
            if (!eligibility.ageOk) {
                reasons.push(`en az ${eligibility.minAccountAgeDays} günlük hesap yaşı (mevcut: ${eligibility.accountAgeDays} gün)`);
            }
            await client.query('ROLLBACK');
            return next(new AppError(403, `Yeni topluluk kurmak için ${reasons.join(' ve ')} gereklidir.`));
        }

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
            rules: [],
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

router.put('/:name', authenticateToken, validate({ params: communityNameParamSchema, body: updateCommunitySchema }), async (req, res, next) => {
    const { name } = req.validated.params;
    const { display_name, description, banner_color, rules, wiki_content } = req.validated.body;

    try {
        const { community } = await requireCommunityMod(name, req.user.id);
        const nextDisplay = display_name !== undefined ? display_name : community.display_name;
        const nextDesc = description !== undefined ? description : community.description;
        const nextColor = banner_color !== undefined ? banner_color : community.banner_color;
        const nextRules = rules !== undefined ? JSON.stringify(rules) : community.rules;
        const nextWiki = wiki_content !== undefined ? wiki_content : (community.wiki_content || '');

        const updated = await pool.query(
            `UPDATE communities
             SET display_name = $1, description = $2, banner_color = $3, rules = $4, wiki_content = $5
             WHERE id = $6
             RETURNING *`,
            [nextDisplay, nextDesc, nextColor, nextRules, nextWiki, community.id]
        );
        await logModAction(pool, {
            communityId: community.id,
            moderatorId: req.user.id,
            action: wiki_content !== undefined && display_name === undefined && rules === undefined ? 'update_wiki' : 'update_settings',
            targetType: 'community',
            targetId: community.id,
            details: `n/${name} topluluk ayarları/wiki güncellendi`
        });
        const row = updated.rows[0];
        row.rules = parseRules(row.rules);
        res.json(row);
    } catch (err) {
        next(err);
    }
});

router.get('/:name/flairs', validate({ params: communityNameParamSchema }), async (req, res, next) => {
    const { name } = req.validated.params;
    try {
        const commRes = await pool.query('SELECT id FROM communities WHERE name = $1', [name]);
        if (!commRes.rows[0]) return next(new AppError(404, 'Topluluk bulunamadı.'));
        const flairsRes = await pool.query(
            `SELECT id, label, bg_color, text_color, kind, created_at
             FROM community_flairs
             WHERE community_id = $1
             ORDER BY kind ASC, label ASC`,
            [commRes.rows[0].id]
        );
        res.json({ flairs: flairsRes.rows });
    } catch (err) {
        next(err);
    }
});

router.post('/:name/flairs', authenticateToken, validate({ params: communityNameParamSchema, body: flairSchema }), async (req, res, next) => {
    const { name } = req.validated.params;
    const { label, bg_color, text_color, kind } = req.validated.body;
    try {
        const { community } = await requireCommunityMod(name, req.user.id);
        const ins = await pool.query(
            `INSERT INTO community_flairs (community_id, label, bg_color, text_color, kind)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING id, label, bg_color, text_color, kind, created_at`,
            [community.id, label, bg_color, text_color, kind]
        );
        await logModAction(pool, {
            communityId: community.id,
            moderatorId: req.user.id,
            action: 'create_flair',
            targetType: 'flair',
            targetId: ins.rows[0].id,
            details: `${kind} flair: ${label}`
        });
        res.status(201).json(ins.rows[0]);
    } catch (err) {
        if (err && err.code === '23505') {
            return next(new AppError(409, 'Bu flair zaten mevcut.'));
        }
        next(err);
    }
});

router.delete('/:name/flairs/:flairId', authenticateToken, validate({ params: flairDeleteParamsSchema }), async (req, res, next) => {
    const { name, flairId } = req.validated.params;
    try {
        const { community } = await requireCommunityMod(name, req.user.id);
        const del = await pool.query(
            'DELETE FROM community_flairs WHERE id = $1 AND community_id = $2 RETURNING label',
            [flairId, community.id]
        );
        if (!del.rows[0]) return next(new AppError(404, 'Flair bulunamadı.'));
        await logModAction(pool, {
            communityId: community.id,
            moderatorId: req.user.id,
            action: 'delete_flair',
            targetType: 'flair',
            targetId: flairId,
            details: `Silinen flair: ${del.rows[0].label}`
        });
        res.json({ deleted: true });
    } catch (err) {
        next(err);
    }
});

router.put('/:name/my-flair', authenticateToken, validate({ params: communityNameParamSchema, body: myFlairSchema }), async (req, res, next) => {
    const { name } = req.validated.params;
    const raw = req.validated.body.user_flair;
    const nextFlair = raw && raw.trim() ? raw.trim() : null;
    try {
        const commRes = await pool.query('SELECT id FROM communities WHERE name = $1', [name]);
        const community = commRes.rows[0];
        if (!community) return next(new AppError(404, 'Topluluk bulunamadı.'));

        const memRes = await pool.query(
            'SELECT id FROM community_members WHERE community_id = $1 AND user_id = $2',
            [community.id, req.user.id]
        );
        if (!memRes.rows[0]) {
            return next(new AppError(403, 'Üye flair’ı ayarlamak için önce topluluğa katılmalısınız.'));
        }

        await pool.query(
            'UPDATE community_members SET user_flair = $1 WHERE id = $2',
            [nextFlair, memRes.rows[0].id]
        );
        res.json({ user_flair: nextFlair });
    } catch (err) {
        next(err);
    }
});

router.get('/:name/modlog', authenticateToken, validate({ params: communityNameParamSchema }), async (req, res, next) => {
    const { name } = req.validated.params;
    try {
        const { community } = await requireCommunityMod(name, req.user.id);
        const logsRes = await pool.query(
            `SELECT ml.id, ml.action, ml.target_type, ml.target_id, ml.details, ml.created_at,
                    u.username AS moderator_username
             FROM mod_logs ml
             LEFT JOIN users u ON ml.moderator_id = u.id
             WHERE ml.community_id = $1
             ORDER BY ml.created_at DESC
             LIMIT 100`,
            [community.id]
        );
        res.json(logsRes.rows);
    } catch (err) {
        next(err);
    }
});

router.post('/:name/media', authenticateToken, validate({ params: communityNameParamSchema }), uploadSingleAvatar.single('image'), async (req, res, next) => {
    const { name } = req.validated.params;
    const kind = req.body?.kind === 'banner' ? 'banner' : 'icon';

    try {
        const { community } = await requireCommunityMod(name, req.user.id);
        if (!req.file) {
            return next(new AppError(400, 'Görsel dosyası gereklidir.'));
        }
        const uploaded = await uploadBufferToCloudinary(req.file, 'needit_communities');
        const col = kind === 'banner' ? 'banner_url' : 'icon_url';
        await pool.query(`UPDATE communities SET ${col} = $1 WHERE id = $2`, [uploaded.url, community.id]);
        res.json({ [col]: uploaded.url });
    } catch (err) {
        next(err);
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
        if (client) await client.query('ROLLBACK');
        next(err);
    } finally {
        if (client) client.release();
    }
});

router.post('/:name/mute', authenticateToken, validate({ params: communityNameParamSchema }), async (req, res, next) => {
    const { name } = req.validated.params;
    const userId = req.user.id;

    try {
        const commRes = await pool.query('SELECT id FROM communities WHERE name = $1', [name]);
        const community = commRes.rows[0];
        if (!community) return next(new AppError(404, 'Topluluk bulunamadı.'));

        const existing = await pool.query(
            'SELECT id FROM muted_communities WHERE community_id = $1 AND user_id = $2',
            [community.id, userId]
        );
        let muted;
        if (existing.rows.length > 0) {
            await pool.query('DELETE FROM muted_communities WHERE id = $1', [existing.rows[0].id]);
            muted = false;
        } else {
            await pool.query('INSERT INTO muted_communities (community_id, user_id) VALUES ($1, $2)', [community.id, userId]);
            muted = true;
        }
        res.json({ muted });
    } catch (err) {
        next(err);
    }
});

router.get('/:name/moderators', validate({ params: communityNameParamSchema }), async (req, res, next) => {
    const { name } = req.validated.params;
    try {
        const commRes = await pool.query('SELECT id FROM communities WHERE name = $1', [name]);
        if (commRes.rows.length === 0) return next(new AppError(404, 'Topluluk bulunamadı.'));

        const modsRes = await pool.query(
            `SELECT u.id, u.username, u.avatar_url, cm.role
             FROM community_members cm
             JOIN users u ON cm.user_id = u.id
             WHERE cm.community_id = $1 AND cm.role IN ('admin', 'moderator')
             ORDER BY CASE WHEN cm.role = 'admin' THEN 0 ELSE 1 END, u.username ASC`,
            [commRes.rows[0].id]
        );
        res.json(modsRes.rows);
    } catch (err) {
        next(err);
    }
});

router.post('/:name/moderators', authenticateToken, validate({ params: communityNameParamSchema, body: moderatorActionSchema }), async (req, res, next) => {
    const { name } = req.validated.params;
    const { username, action } = req.validated.body;

    try {
        const { community } = await requireCommunityMod(name, req.user.id, { adminOnly: true });
        const targetRes = await pool.query('SELECT id, username FROM users WHERE username = $1', [username]);
        const target = targetRes.rows[0];
        if (!target) return next(new AppError(404, 'Kullanıcı bulunamadı.'));

        if (action === 'add') {
            await pool.query(
                `INSERT INTO community_members (community_id, user_id, role)
                 VALUES ($1, $2, 'moderator')
                 ON CONFLICT (community_id, user_id)
                 DO UPDATE SET role = CASE WHEN community_members.role = 'admin' THEN 'admin' ELSE 'moderator' END`,
                [community.id, target.id]
            );
        } else {
            if (target.id === req.user.id) {
                return next(new AppError(400, 'Kendi yöneticilik rolünüzü kaldıramazsınız.'));
            }
            await pool.query(
                `UPDATE community_members SET role = 'member'
                 WHERE community_id = $1 AND user_id = $2 AND role = 'moderator'`,
                [community.id, target.id]
            );
        }

        await logModAction(pool, {
            communityId: community.id,
            moderatorId: req.user.id,
            action: action === 'add' ? 'add_mod' : 'remove_mod',
            targetType: 'user',
            targetId: target.id,
            details: `u/${target.username}`
        });

        const modsRes = await pool.query(
            `SELECT u.id, u.username, u.avatar_url, cm.role
             FROM community_members cm
             JOIN users u ON cm.user_id = u.id
             WHERE cm.community_id = $1 AND cm.role IN ('admin', 'moderator')
             ORDER BY CASE WHEN cm.role = 'admin' THEN 0 ELSE 1 END, u.username ASC`,
            [community.id]
        );
        res.json(modsRes.rows);
    } catch (err) {
        next(err);
    }
});

router.get('/:name/bans', authenticateToken, validate({ params: communityNameParamSchema }), async (req, res, next) => {
    try {
        const { community } = await requireCommunityMod(req.validated.params.name, req.user.id);
        const bansRes = await pool.query(
            `SELECT cb.id, cb.user_id, cb.reason, cb.created_at,
                    u.username, u.avatar_url, b.username AS banned_by_username
             FROM community_bans cb
             JOIN users u ON cb.user_id = u.id
             LEFT JOIN users b ON cb.banned_by = b.id
             WHERE cb.community_id = $1
             ORDER BY cb.created_at DESC`,
            [community.id]
        );
        res.json(bansRes.rows);
    } catch (err) {
        next(err);
    }
});

router.post('/:name/bans', authenticateToken, validate({ params: communityNameParamSchema, body: banUserSchema }), async (req, res, next) => {
    const { name } = req.validated.params;
    const { username, reason } = req.validated.body;

    try {
        const { community } = await requireCommunityMod(name, req.user.id);
        const userRes = await pool.query('SELECT id, username FROM users WHERE username = $1', [username]);
        const target = userRes.rows[0];
        if (!target) return next(new AppError(404, 'Kullanıcı bulunamadı.'));
        if (target.id === req.user.id) return next(new AppError(400, 'Kendinizi yasaklayamazsınız.'));

        const roleRes = await pool.query(
            'SELECT role FROM community_members WHERE community_id = $1 AND user_id = $2',
            [community.id, target.id]
        );
        if (roleRes.rows[0]?.role === 'admin') {
            return next(new AppError(403, 'Topluluk yöneticisi yasaklanamaz.'));
        }

        await pool.query(
            `INSERT INTO community_bans (community_id, user_id, banned_by, reason)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (community_id, user_id)
             DO UPDATE SET banned_by = $3, reason = $4, created_at = NOW()`,
            [community.id, target.id, req.user.id, reason]
        );

        await logModAction(pool, {
            communityId: community.id,
            moderatorId: req.user.id,
            action: 'ban_user',
            targetType: 'user',
            targetId: target.id,
            details: `u/${target.username}${reason ? `: ${reason}` : ''}`
        });

        res.status(201).json({ message: `${target.username} topluluktan yasaklandı.`, user_id: target.id });
    } catch (err) {
        next(err);
    }
});

router.delete('/:name/bans/:userId', authenticateToken, validate({ params: banParamsSchema }), async (req, res, next) => {
    const { name, userId } = req.validated.params;
    try {
        const { community } = await requireCommunityMod(name, req.user.id);
        await pool.query('DELETE FROM community_bans WHERE community_id = $1 AND user_id = $2', [community.id, userId]);
        await logModAction(pool, {
            communityId: community.id,
            moderatorId: req.user.id,
            action: 'unban_user',
            targetType: 'user',
            targetId: userId,
            details: `Kullanıcı #${userId} yasağı kaldırıldı`
        });
        res.json({ message: 'Yasak kaldırıldı.' });
    } catch (err) {
        next(err);
    }
});

router.get('/:name/reports', authenticateToken, validate({ params: communityNameParamSchema }), async (req, res, next) => {
    try {
        const { community } = await requireCommunityMod(req.validated.params.name, req.user.id);
        const reportsRes = await pool.query(
            `SELECT r.id, r.target_type, r.target_id, r.reason, r.status, r.created_at, r.resolved_at,
                    rep.username AS reporter_username,
                    p.id AS post_id, p.title AS post_title, p.is_removed AS post_is_removed,
                    c.content AS comment_content, c.is_deleted AS comment_is_deleted,
                    author_p.username AS post_author, author_c.username AS comment_author
             FROM reports r
             JOIN users rep ON r.reporter_id = rep.id
             LEFT JOIN comments c ON r.target_type = 'comment' AND r.target_id = c.id
             LEFT JOIN posts p ON (r.target_type = 'post' AND r.target_id = p.id) OR (r.target_type = 'comment' AND c.post_id = p.id)
             LEFT JOIN users author_p ON p.user_id = author_p.id
             LEFT JOIN users author_c ON c.user_id = author_c.id
             WHERE p.community_id = $1
             ORDER BY CASE WHEN r.status = 'open' THEN 0 ELSE 1 END, r.created_at DESC
             LIMIT 100`,
            [community.id]
        );
        res.json(reportsRes.rows);
    } catch (err) {
        next(err);
    }
});

router.put('/:name/reports/:reportId', authenticateToken, validate({ params: reportParamsSchema, body: resolveReportSchema }), async (req, res, next) => {
    const { name, reportId } = req.validated.params;
    const { status, action } = req.validated.body;

    let client;
    try {
        const { community } = await requireCommunityMod(name, req.user.id);
        client = await pool.connect();
        await client.query('BEGIN');

        const repRes = await client.query(
            `SELECT r.*,
                    CASE
                        WHEN r.target_type = 'post' THEN (SELECT community_id FROM posts WHERE id = r.target_id)
                        ELSE (SELECT p.community_id FROM comments c JOIN posts p ON c.post_id = p.id WHERE c.id = r.target_id)
                    END AS target_community_id
             FROM reports r
             WHERE r.id = $1`,
            [reportId]
        );
        const report = repRes.rows[0];
        if (!report || report.target_community_id !== community.id) {
            await client.query('ROLLBACK');
            return next(new AppError(404, 'Şikayet kaydı bu toplulukta bulunamadı.'));
        }

        if (action === 'remove') {
            if (report.target_type === 'post') {
                await client.query(
                    `UPDATE posts SET is_removed = TRUE, removed_reason = $1 WHERE id = $2`,
                    [report.reason, report.target_id]
                );
            } else if (report.target_type === 'comment') {
                await client.query(
                    `UPDATE comments SET is_deleted = TRUE, deleted_by = 'moderator', content = '', media_url = NULL, updated_at = NOW() WHERE id = $1`,
                    [report.target_id]
                );
            }
        }

        await client.query(
            `UPDATE reports SET status = $1, resolved_by = $2, resolved_at = NOW() WHERE id = $3`,
            [status, req.user.id, reportId]
        );

        await client.query('COMMIT');
        await logModAction(client, {
            communityId: community.id,
            moderatorId: req.user.id,
            action: 'resolve_report',
            targetType: report.target_type,
            targetId: report.target_id,
            details: `Durum: ${status}, İşlem: ${action}`
        });
        res.json({ message: 'Şikayet güncellendi.', status, action });
    } catch (err) {
        if (client) await client.query('ROLLBACK');
        next(err);
    } finally {
        if (client) client.release();
    }
});

module.exports = router;
