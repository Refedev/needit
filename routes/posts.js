const express = require('express');
const { z } = require('zod');
const { pool } = require('../db/database');
const { authenticateToken, optionalAuth } = require('../middleware/auth');
const { validate, idParamSchema } = require('../middleware/validate');
const { upload, uploadBufferToCloudinary, deleteMediaList } = require('../config/cloudinary');
const { AWARD_CATALOG, EXCLUSIVE_AWARDS, POPULAR_AUTHOR_KARMA_THRESHOLD, grantExclusiveAward } = require('../config/awards');
const { sanitizeRichText, isEmptyRichText, validateHttpUrl } = require('../utils/sanitize');
const { createNotification } = require('../utils/notifications');
const { notifyMentions } = require('../utils/mentions');
const { fetchLinkPreview } = require('../utils/linkPreview');
const { formatBasePostRow, buildPollSummary, enrichPosts } = require('../utils/postQueries');
const { logModAction } = require('../utils/modLog');
const { safeRecordDailyStreak, checkAndNotifyVoteMilestone } = require('../utils/retention');
const AppError = require('../utils/AppError');

const router = express.Router();

const listPostsQuerySchema = z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(15),
    sort: z.enum(['hot', 'new', 'top', 'rising', 'controversial']).default('hot'),
    timeframe: z.enum(['day', 'week', 'month', 'all']).default('all'),
    community: z.string().trim().toLowerCase().max(32).optional(),
    flair: z.string().trim().max(50).optional(),
    type: z.enum(['all', 'text', 'image', 'video', 'media', 'link', 'poll']).default('all'),
    customFeed: z.coerce.number().int().positive().optional(),
    cursor: z.string().trim().max(120).optional(),
    q: z.string().trim().max(120).optional(),
    feed: z.enum(['all', 'subscribed', 'popular', 'saved']).default('all')
});

const relatedQuerySchema = z.object({
    limit: z.coerce.number().int().min(1).max(8).default(4)
});

const voteSchema = z.object({
    voteType: z.union([z.literal(1), z.literal(-1)], {
        error: 'Oy değeri yalnızca 1 veya -1 olabilir.'
    })
});

const pollVoteSchema = z.object({
    optionId: z.coerce.number().int().positive('Geçersiz anket seçeneği.')
});

const awardSchema = z.object({
    awardType: z.string().trim().min(1, 'Ödül türü belirtilmelidir.'),
    useInventory: z.boolean().optional().default(false)
});

const reportSchema = z.object({
    reason: z
        .string()
        .trim()
        .min(5, 'Şikayet sebebi en az 5 karakter olmalıdır.')
        .max(300, 'Şikayet sebebi en fazla 300 karakter olabilir.')
});

const editPostSchema = z.object({
    title: z.string().trim().min(3, 'Başlık en az 3 karakter olmalıdır.').max(300).optional(),
    content: z.string().max(50000).optional(),
    flair: z.string().trim().max(50).nullable().optional(),
    is_nsfw: z.boolean().optional(),
    is_spoiler: z.boolean().optional(),
    is_oc: z.boolean().optional()
});

const removePostSchema = z.object({
    restore: z.boolean().optional().default(false),
    reason: z.string().trim().max(300).optional().default('')
});

function parseBoolFlag(val) {
    return val === true || val === 'true' || val === '1' || val === 1;
}

async function checkPostCommunityMod(db, communityId, userId) {
    if (!communityId || !userId) return false;
    const modRes = await db.query(
        `SELECT role FROM community_members
         WHERE community_id = $1 AND user_id = $2 AND role IN ('admin', 'moderator')`,
        [communityId, userId]
    );
    return modRes.rows.length > 0;
}

const linkPreviewBodySchema = z.object({
    url: z.string().trim().min(1, 'URL gereklidir.').max(2048, 'URL çok uzun.')
});

const discussionsQuerySchema = z.object({
    limit: z.coerce.number().int().min(1).max(10).default(4)
});

router.get('/awards/catalog', (_req, res) => {
    res.json({
        awards: Object.values(AWARD_CATALOG),
        exclusiveAwards: Object.values(EXCLUSIVE_AWARDS)
    });
});

router.get('/discussions', optionalAuth, validate({ query: discussionsQuerySchema }), async (req, res, next) => {
    const { limit } = req.validated.query;
    const userId = req.user ? req.user.id : null;

    try {
        const params = [];
        const conditions = ['p.is_removed = FALSE'];
        if (userId) {
            params.push(userId);
            const uIdx = params.length;
            conditions.push(`p.user_id NOT IN (SELECT blocked_id FROM user_blocks WHERE blocker_id = $${uIdx})`);
            conditions.push(`p.id NOT IN (SELECT post_id FROM hidden_posts WHERE user_id = $${uIdx})`);
            conditions.push(`(p.community_id IS NULL OR p.community_id NOT IN (SELECT community_id FROM muted_communities WHERE user_id = $${uIdx}))`);
        }
        params.push(limit);
        const limitIdx = params.length;

        const sql = `
            SELECT
                p.id,
                p.title,
                p.created_at,
                c.name AS community_name,
                c.banner_color AS community_banner_color,
                COALESCE(cm_agg.comment_count, 0)::int AS comment_count,
                COALESCE(cm_agg.recent_comments, 0)::int AS recent_comments
            FROM posts p
            LEFT JOIN communities c ON p.community_id = c.id
            LEFT JOIN (
                SELECT post_id,
                       COUNT(*)::int AS comment_count,
                       SUM(CASE WHEN created_at >= NOW() - INTERVAL '24 hours' THEN 1 ELSE 0 END)::int AS recent_comments
                FROM comments
                WHERE is_deleted = FALSE
                GROUP BY post_id
            ) cm_agg ON cm_agg.post_id = p.id
            WHERE ${conditions.join(' AND ')}
            ORDER BY
                CASE WHEN COALESCE(cm_agg.recent_comments, 0) > 0 THEN 1 ELSE 0 END DESC,
                COALESCE(cm_agg.recent_comments, 0) DESC,
                COALESCE(cm_agg.comment_count, 0) DESC,
                p.created_at DESC
            LIMIT $${limitIdx}
        `;

        const result = await pool.query(sql, params);
        res.json(result.rows.map((row) => ({
            id: Number(row.id),
            title: row.title,
            community_name: row.community_name || null,
            community_banner_color: row.community_banner_color || null,
            comment_count: Number(row.comment_count || 0),
            recent_comments: Number(row.recent_comments || 0),
            created_at: row.created_at
        })));
    } catch (err) {
        next(err);
    }
});

router.post('/link-preview', authenticateToken, validate({ body: linkPreviewBodySchema }), async (req, res, next) => {
    const validUrl = validateHttpUrl(req.validated.body.url);
    if (!validUrl) {
        return next(new AppError(400, 'Geçerli bir http/https bağlantısı girin.'));
    }

    try {
        const preview = await fetchLinkPreview(validUrl);
        res.json({ preview: preview || null });
    } catch {
        res.json({ preview: null });
    }
});

router.get('/', optionalAuth, validate({ query: listPostsQuerySchema }), async (req, res, next) => {
    const { page, limit, sort, timeframe, community, flair, type, customFeed, cursor, q, feed } = req.validated.query;
    const userId = req.user ? req.user.id : null;
    const offset = (page - 1) * limit;

    try {
        if ((feed === 'subscribed' || feed === 'saved') && !userId) {
            return res.json({
                posts: [],
                pagination: { page, limit, total: 0, totalPages: 0, hasMore: false, nextCursor: null }
            });
        }

        const filterParams = [];
        const conditions = ['p.is_removed = FALSE'];

        if (community) {
            filterParams.push(community);
            conditions.push(`c.name = $${filterParams.length}`);
        }

        if (flair) {
            filterParams.push(flair);
            conditions.push(`LOWER(COALESCE(p.flair, '')) = LOWER($${filterParams.length})`);
        }

        if (type && type !== 'all') {
            if (type === 'poll') {
                conditions.push(`(p.type = 'poll' OR EXISTS (SELECT 1 FROM poll_options po WHERE po.post_id = p.id))`);
            } else if (type === 'media') {
                conditions.push(`(p.type IN ('image', 'video') OR (p.media_url IS NOT NULL AND p.media_url <> '' AND p.media_url <> '[]'))`);
            } else if (type === 'link') {
                conditions.push(`(p.type = 'link' OR (p.link_url IS NOT NULL AND p.link_url <> ''))`);
            } else {
                filterParams.push(type);
                conditions.push(`p.type = $${filterParams.length}`);
            }
        }

        if (customFeed) {
            const feedRes = await pool.query('SELECT id, user_id, is_public FROM custom_feeds WHERE id = $1', [customFeed]);
            const cf = feedRes.rows[0];
            if (!cf || (!cf.is_public && cf.user_id !== userId)) {
                return next(new AppError(404, 'Özel akış bulunamadı.'));
            }
            filterParams.push(customFeed);
            conditions.push(`p.community_id IN (SELECT community_id FROM custom_feed_communities WHERE feed_id = $${filterParams.length})`);
        }

        if (feed === 'subscribed' && userId) {
            filterParams.push(userId);
            conditions.push(`p.community_id IN (SELECT community_id FROM community_members WHERE user_id = $${filterParams.length})`);
        } else if (feed === 'saved' && userId) {
            filterParams.push(userId);
            conditions.push(`p.id IN (SELECT post_id FROM saved_posts WHERE user_id = $${filterParams.length})`);
        } else if (feed === 'popular') {
            conditions.push('p.is_nsfw = FALSE');
        }

        if (userId) {
            filterParams.push(userId);
            const uIdx = filterParams.length;
            conditions.push(`p.user_id NOT IN (SELECT blocked_id FROM user_blocks WHERE blocker_id = $${uIdx})`);
            conditions.push(`p.id NOT IN (SELECT post_id FROM hidden_posts WHERE user_id = $${uIdx})`);
            if (!community && !customFeed && feed !== 'saved') {
                conditions.push(`(p.community_id IS NULL OR p.community_id NOT IN (SELECT community_id FROM muted_communities WHERE user_id = $${uIdx}))`);
            }
        }

        if (q) {
            filterParams.push(q);
            const ftsIdx = filterParams.length;
            filterParams.push(`%${q}%`);
            const idx = filterParams.length;
            conditions.push(`(to_tsvector('simple', COALESCE(p.title, '') || ' ' || COALESCE(p.content, '')) @@ plainto_tsquery('simple', $${ftsIdx}) OR p.title ILIKE $${idx} OR p.content ILIKE $${idx} OR u.username ILIKE $${idx} OR COALESCE(c.name, '') ILIKE $${idx})`);
        }

        if ((sort === 'top' || Boolean(q)) && timeframe !== 'all') {
            const intervals = {
                day: '1 day',
                week: '7 days',
                month: '30 days'
            };
            conditions.push(`p.created_at >= NOW() - INTERVAL '${intervals[timeframe]}'`);
        } else if (sort === 'rising') {
            conditions.push(`p.created_at >= NOW() - INTERVAL '48 hours'`);
        }

        let usingCursor = false;
        if (sort === 'new' && !community && cursor) {
            try {
                const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
                const sepIdx = decoded.lastIndexOf('|');
                if (sepIdx > 0) {
                    const isoStr = decoded.slice(0, sepIdx);
                    const cid = Number(decoded.slice(sepIdx + 1));
                    const dt = new Date(isoStr);
                    if (!Number.isNaN(dt.getTime()) && Number.isInteger(cid) && cid > 0) {
                        filterParams.push(dt.toISOString());
                        const tIdx = filterParams.length;
                        filterParams.push(cid);
                        const idIdx = filterParams.length;
                        conditions.push(`(p.created_at < $${tIdx}::timestamptz OR (p.created_at = $${tIdx}::timestamptz AND p.id < $${idIdx}))`);
                        usingCursor = true;
                    }
                }
            } catch {
                // ignore malformed cursor
            }
        }

        const whereSql = `WHERE ${conditions.join(' AND ')}`;

        let orderBySql = 'p.created_at DESC, p.id DESC';
        if (sort === 'top') {
            orderBySql = 'score DESC, p.created_at DESC';
        } else if (sort === 'hot') {
            // Authentic Reddit Hot formula: log10(max(|score|, 1)) * sign(score) + epoch_seconds / 45000
            orderBySql = `(SIGN(COALESCE(v_agg.score, 0)) * LOG(10, GREATEST(ABS(COALESCE(v_agg.score, 0)), 1)::numeric)::float + (EXTRACT(EPOCH FROM p.created_at) - 1134028003.0) / 45000.0) DESC, p.created_at DESC`;
        } else if (sort === 'rising') {
            orderBySql = `((COALESCE(v_agg.score, 0) + COALESCE(cm_agg.comment_count, 0) * 0.5)::float / POWER(GREATEST(EXTRACT(EPOCH FROM (NOW() - p.created_at)) / 3600.0, 0) + 1.0, 1.2)) DESC, p.created_at DESC`;
        } else if (sort === 'controversial') {
            orderBySql = `(CASE WHEN COALESCE(v_agg.upvotes, 0) > 0 AND COALESCE(v_agg.downvotes, 0) > 0 THEN (v_agg.upvotes + v_agg.downvotes)::float * (LEAST(v_agg.upvotes, v_agg.downvotes)::float / GREATEST(v_agg.upvotes, v_agg.downvotes)::float) ELSE 0 END) DESC, (COALESCE(v_agg.upvotes, 0) + COALESCE(v_agg.downvotes, 0)) DESC, p.created_at DESC`;
        }

        if (community) {
            orderBySql = `p.is_pinned DESC, ${orderBySql}`;
        }

        const countSql = `
            SELECT COUNT(*)::int AS total
            FROM posts p
            JOIN users u ON p.user_id = u.id
            LEFT JOIN communities c ON p.community_id = c.id
            ${whereSql}
        `;
        const countRes = await pool.query(countSql, filterParams);
        const total = countRes.rows[0].total;

        const effectiveOffset = usingCursor ? 0 : offset;
        const userIdx = filterParams.length + 1;
        const limitIdx = filterParams.length + 2;
        const offsetIdx = filterParams.length + 3;
        const listParams = [...filterParams, userId, limit, effectiveOffset];

        const listSql = `
            SELECT
                p.id,
                p.user_id,
                p.type,
                p.title,
                p.content,
                p.media_url,
                p.link_url,
                p.link_preview,
                p.flair,
                cf.bg_color AS flair_bg_color,
                cf.text_color AS flair_text_color,
                p.community_id,
                p.is_edited,
                p.is_pinned,
                p.is_locked,
                p.is_removed,
                p.is_nsfw,
                p.is_spoiler,
                p.is_oc,
                p.crosspost_of,
                p.poll_ends_at,
                p.created_at,
                p.updated_at,
                u.username,
                u.avatar_url,
                c.name AS community_name,
                c.display_name AS community_display_name,
                c.banner_color AS community_banner_color,
                c.icon_url AS community_icon_url,
                COALESCE(v_agg.score, 0)::int AS score,
                COALESCE(cm_agg.comment_count, 0)::int AS comment_count,
                COALESCE(pa_agg.award_count, 0)::int AS award_count,
                COALESCE(my_v.vote_type, 0)::int AS user_vote,
                CASE WHEN $${userIdx}::int IS NOT NULL AND sp.id IS NOT NULL THEN TRUE ELSE FALSE END AS is_saved,
                CASE WHEN $${userIdx}::int IS NOT NULL AND pf.id IS NOT NULL THEN TRUE ELSE FALSE END AS is_following,
                FALSE AS is_hidden
            FROM posts p
            JOIN users u ON p.user_id = u.id
            LEFT JOIN communities c ON p.community_id = c.id
            LEFT JOIN community_flairs cf ON cf.community_id = p.community_id AND cf.kind = 'post' AND LOWER(cf.label) = LOWER(p.flair)
            LEFT JOIN (
                SELECT post_id,
                       SUM(vote_type)::int AS score,
                       SUM(CASE WHEN vote_type = 1 THEN 1 ELSE 0 END)::int AS upvotes,
                       SUM(CASE WHEN vote_type = -1 THEN 1 ELSE 0 END)::int AS downvotes
                FROM votes
                GROUP BY post_id
            ) v_agg ON v_agg.post_id = p.id
            LEFT JOIN (
                SELECT post_id, COUNT(*)::int AS comment_count
                FROM comments
                WHERE is_deleted = FALSE
                GROUP BY post_id
            ) cm_agg ON cm_agg.post_id = p.id
            LEFT JOIN (
                SELECT post_id, COUNT(*)::int AS award_count
                FROM post_awards
                GROUP BY post_id
            ) pa_agg ON pa_agg.post_id = p.id
            LEFT JOIN votes my_v ON my_v.post_id = p.id AND my_v.user_id = $${userIdx}
            LEFT JOIN saved_posts sp ON sp.post_id = p.id AND sp.user_id = $${userIdx}
            LEFT JOIN post_follows pf ON pf.post_id = p.id AND pf.user_id = $${userIdx}
            ${whereSql}
            ORDER BY ${orderBySql}
            LIMIT $${limitIdx} OFFSET $${offsetIdx}
        `;

        const result = await pool.query(listSql, listParams);
        const posts = await enrichPosts(pool, result.rows, userId);
        const hasMore = effectiveOffset + posts.length < total;
        let nextCursor = null;
        if (hasMore && sort === 'new' && !community && posts.length > 0) {
            const last = posts[posts.length - 1];
            nextCursor = Buffer.from(`${new Date(last.created_at).toISOString()}|${last.id}`).toString('base64url');
        }

        res.json({
            posts,
            pagination: {
                page,
                limit,
                total,
                totalPages: Math.ceil(total / limit),
                hasMore,
                nextCursor
            }
        });
    } catch (err) {
        next(err);
    }
});

router.get('/:id/related', optionalAuth, validate({ params: idParamSchema, query: relatedQuerySchema }), async (req, res, next) => {
    const postId = req.validated.params.id;
    const { limit } = req.validated.query;
    const userId = req.user ? req.user.id : null;

    try {
        const targetRes = await pool.query(
            'SELECT id, community_id, is_nsfw FROM posts WHERE id = $1',
            [postId]
        );
        const target = targetRes.rows[0];
        if (!target) {
            return next(new AppError(404, 'Gönderi bulunamadı.'));
        }

        const params = [postId, Boolean(target.is_nsfw), target.community_id];
        const conditions = [
            'p.is_removed = FALSE',
            'p.id <> $1',
            '($2::boolean = TRUE OR p.is_nsfw = FALSE)'
        ];

        if (userId) {
            params.push(userId);
            const uIdx = params.length;
            conditions.push(`p.user_id NOT IN (SELECT blocked_id FROM user_blocks WHERE blocker_id = $${uIdx})`);
            conditions.push(`p.id NOT IN (SELECT post_id FROM hidden_posts WHERE user_id = $${uIdx})`);
            conditions.push(`(p.community_id IS NULL OR p.community_id NOT IN (SELECT community_id FROM muted_communities WHERE user_id = $${uIdx}))`);
        }

        params.push(limit);
        const limitIdx = params.length;

        const relatedRes = await pool.query(
            `SELECT
                p.id,
                p.title,
                p.type,
                p.flair,
                p.is_nsfw,
                p.is_spoiler,
                p.media_url,
                p.community_id,
                p.created_at,
                u.username,
                c.name AS community_name,
                c.display_name AS community_display_name,
                c.banner_color AS community_banner_color,
                COALESCE(v_agg.score, 0)::int AS score,
                COALESCE(c_agg.comment_count, 0)::int AS comment_count
             FROM posts p
             JOIN users u ON p.user_id = u.id
             LEFT JOIN communities c ON p.community_id = c.id
             LEFT JOIN (
                 SELECT post_id, SUM(vote_type)::int AS score
                 FROM votes
                 GROUP BY post_id
             ) v_agg ON v_agg.post_id = p.id
             LEFT JOIN (
                 SELECT post_id, COUNT(*)::int AS comment_count
                 FROM comments
                 WHERE is_deleted = FALSE
                 GROUP BY post_id
             ) c_agg ON c_agg.post_id = p.id
             WHERE ${conditions.join(' AND ')}
             ORDER BY
                 CASE WHEN $3::int IS NOT NULL AND p.community_id = $3 THEN 0 ELSE 1 END ASC,
                 (COALESCE(c_agg.comment_count, 0) * 3 + COALESCE(v_agg.score, 0)) DESC,
                 p.created_at DESC
             LIMIT $${limitIdx}`,
            params
        );

        const items = relatedRes.rows.map((row) => {
            let thumbnailUrl = null;
            if (!row.is_nsfw && !row.is_spoiler && row.media_url) {
                try {
                    const parsed = JSON.parse(row.media_url);
                    if (Array.isArray(parsed)) {
                        const firstImg = parsed.find((m) => m && m.type === 'image' && m.url);
                        if (firstImg) thumbnailUrl = firstImg.url;
                    }
                } catch {
                    thumbnailUrl = null;
                }
            }

            return {
                id: row.id,
                title: row.title,
                type: row.type,
                flair: row.flair || null,
                is_nsfw: Boolean(row.is_nsfw),
                is_spoiler: Boolean(row.is_spoiler),
                thumbnail_url: thumbnailUrl,
                community_name: row.community_name || null,
                community_display_name: row.community_display_name || null,
                community_banner_color: row.community_banner_color || null,
                username: row.username,
                score: Number(row.score || 0),
                comment_count: Number(row.comment_count || 0),
                created_at: row.created_at,
                same_community: Boolean(target.community_id && Number(row.community_id) === Number(target.community_id))
            };
        });

        res.json(items);
    } catch (err) {
        next(err);
    }
});

router.get('/:id', optionalAuth, validate({ params: idParamSchema }), async (req, res, next) => {
    const postId = req.validated.params.id;
    const userId = req.user ? req.user.id : null;

    try {
        const result = await pool.query(
            `SELECT
                p.*,
                u.username,
                u.avatar_url,
                u.karma::int AS user_karma,
                c.name AS community_name,
                c.display_name AS community_display_name,
                c.banner_color AS community_banner_color,
                c.icon_url AS community_icon_url,
                cf.bg_color AS flair_bg_color,
                cf.text_color AS flair_text_color,
                COALESCE((SELECT SUM(vote_type)::int FROM votes WHERE post_id = p.id), 0) AS score,
                COALESCE((SELECT COUNT(*)::int FROM comments WHERE post_id = p.id AND is_deleted = FALSE), 0) AS comment_count,
                COALESCE((SELECT vote_type::int FROM votes WHERE post_id = p.id AND user_id = $2), 0) AS user_vote,
                CASE WHEN $2::int IS NOT NULL AND EXISTS(SELECT 1 FROM saved_posts WHERE post_id = p.id AND user_id = $2) THEN TRUE ELSE FALSE END AS is_saved,
                CASE WHEN $2::int IS NOT NULL AND EXISTS(SELECT 1 FROM post_follows WHERE post_id = p.id AND user_id = $2) THEN TRUE ELSE FALSE END AS is_following,
                CASE WHEN $2::int IS NOT NULL AND EXISTS(SELECT 1 FROM hidden_posts WHERE post_id = p.id AND user_id = $2) THEN TRUE ELSE FALSE END AS is_hidden,
                CASE WHEN $2::int IS NOT NULL AND p.community_id IS NOT NULL AND EXISTS(
                    SELECT 1 FROM community_members WHERE community_id = p.community_id AND user_id = $2 AND role IN ('admin', 'moderator')
                ) THEN TRUE ELSE FALSE END AS is_moderator
             FROM posts p
             JOIN users u ON p.user_id = u.id
             LEFT JOIN communities c ON p.community_id = c.id
             LEFT JOIN community_flairs cf ON cf.community_id = p.community_id AND cf.kind = 'post' AND LOWER(cf.label) = LOWER(p.flair)
             WHERE p.id = $1`,
            [postId, userId]
        );

        const row = result.rows[0];
        if (!row) {
            return next(new AppError(404, 'Gönderi bulunamadı.'));
        }

        const awardsResult = await pool.query(
            `SELECT award_type, COUNT(*)::int AS count
             FROM post_awards
             WHERE post_id = $1
             GROUP BY award_type`,
            [postId]
        );

        const [post] = await enrichPosts(pool, [row], userId);
        if (post.is_removed && !post.is_moderator && post.user_id !== userId) {
            post.content = '';
            post.media_url = null;
            post.media = [];
            post.link_url = null;
            post.link_preview = null;
        }

        post.awards = awardsResult.rows.map((a) => ({
            ...a,
            icon: AWARD_CATALOG[a.award_type]?.icon || 'bi-trophy-fill',
            tier: AWARD_CATALOG[a.award_type]?.tier || 'gold'
        }));
        post.award_count = post.awards.reduce((sum, a) => sum + a.count, 0);

        res.json(post);
    } catch (err) {
        next(err);
    }
});

router.post('/', authenticateToken, upload.array('media', 10), async (req, res, next) => {
    const userId = req.user.id;
    try {
        const rawTitle = typeof req.body.title === 'string' ? req.body.title.trim() : '';
        if (rawTitle.length < 3 || rawTitle.length > 300) {
            return next(new AppError(400, 'Gönderi başlığı 3 ile 300 karakter arasında olmalıdır.'));
        }

        let communityId = null;
        if (req.body.community_id !== undefined && req.body.community_id !== '' && req.body.community_id !== 'null') {
            const parsedId = Number(req.body.community_id);
            if (!Number.isInteger(parsedId) || parsedId <= 0) {
                return next(new AppError(400, 'Geçersiz topluluk kimliği.'));
            }
            const commCheck = await pool.query('SELECT id FROM communities WHERE id = $1', [parsedId]);
            if (commCheck.rows.length === 0) {
                return next(new AppError(404, 'Seçilen topluluk bulunamadı.'));
            }
            const banCheck = await pool.query(
                'SELECT id FROM community_bans WHERE community_id = $1 AND user_id = $2',
                [parsedId, userId]
            );
            if (banCheck.rows.length > 0) {
                return next(new AppError(403, 'Bu topluluktan yasaklandınız.'));
            }
            communityId = parsedId;
        }

        const flair = typeof req.body.flair === 'string' && req.body.flair.trim()
            ? req.body.flair.trim().slice(0, 50)
            : null;

        const isNsfw = parseBoolFlag(req.body.is_nsfw);
        const isSpoiler = parseBoolFlag(req.body.is_spoiler);
        const isOc = parseBoolFlag(req.body.is_oc);

        let crosspostOf = null;
        if (req.body.crosspost_of !== undefined && req.body.crosspost_of !== '' && req.body.crosspost_of !== 'null') {
            const cpId = Number(req.body.crosspost_of);
            if (!Number.isInteger(cpId) || cpId <= 0) {
                return next(new AppError(400, 'Geçersiz crosspost kimliği.'));
            }
            const cpCheck = await pool.query('SELECT id, is_removed FROM posts WHERE id = $1', [cpId]);
            if (cpCheck.rows.length === 0 || cpCheck.rows[0].is_removed) {
                return next(new AppError(404, 'Crosspost yapılacak gönderi bulunamadı.'));
            }
            crosspostOf = cpId;
        }

        let pollOptions = [];
        if (req.body.poll_options !== undefined && req.body.poll_options !== '') {
            let rawOpts = req.body.poll_options;
            if (typeof rawOpts === 'string') {
                try {
                    rawOpts = JSON.parse(rawOpts);
                } catch {
                    return next(new AppError(400, 'Geçersiz anket seçenekleri formatı.'));
                }
            }
            if (!Array.isArray(rawOpts)) {
                return next(new AppError(400, 'Anket seçenekleri dizi olmalıdır.'));
            }
            pollOptions = rawOpts
                .map((o) => (typeof o === 'string' ? o.trim().slice(0, 120) : ''))
                .filter(Boolean);
            if (pollOptions.length > 0 && (pollOptions.length < 2 || pollOptions.length > 6)) {
                return next(new AppError(400, 'Anket en az 2, en fazla 6 seçenek içermelidir.'));
            }
        }

        const pollDays = Math.min(7, Math.max(1, Number(req.body.poll_duration_days) || 3));
        const pollEndsAt = pollOptions.length >= 2
            ? new Date(Date.now() + pollDays * 24 * 60 * 60 * 1000)
            : null;

        let linkUrl = null;
        let linkPreviewJson = null;
        if (typeof req.body.link_url === 'string' && req.body.link_url.trim()) {
            linkUrl = validateHttpUrl(req.body.link_url);
            const preview = await fetchLinkPreview(linkUrl);
            if (preview) {
                linkPreviewJson = JSON.stringify(preview);
            }
        }

        const sanitizedContent = sanitizeRichText(req.body.content || '');
        const hasText = !isEmptyRichText(sanitizedContent);
        const files = Array.isArray(req.files) ? req.files : [];

        if (!hasText && files.length === 0 && !linkUrl && pollOptions.length < 2 && !crosspostOf) {
            return next(new AppError(400, 'Gönderi için metin, medya, bağlantı veya anket eklemelisiniz.'));
        }

        const uploadedMedia = [];
        for (const file of files) {
            const uploaded = await uploadBufferToCloudinary(file, 'needit_uploads');
            uploadedMedia.push(uploaded);
        }

        let postType = 'text';
        if (pollOptions.length >= 2) {
            postType = 'poll';
        } else if (crosspostOf) {
            postType = 'crosspost';
        } else if (uploadedMedia.length > 0) {
            const hasVideo = uploadedMedia.some((m) => m.type === 'video');
            const hasImage = uploadedMedia.some((m) => m.type === 'image');
            postType = hasVideo && !hasImage ? 'video' : 'image';
        } else if (linkUrl) {
            postType = 'link';
        }

        const mediaUrlJson = uploadedMedia.length > 0 ? JSON.stringify(uploadedMedia) : null;

        const client = await pool.connect();
        let createdPostId = null;
        const io = req.app.get('io');
        try {
            await client.query('BEGIN');
            const insertRes = await client.query(
                `INSERT INTO posts (
                    user_id, community_id, type, title, content, media_url, link_url, link_preview,
                    flair, is_nsfw, is_spoiler, is_oc, crosspost_of, poll_ends_at
                 )
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
                 RETURNING id`,
                [
                    userId, communityId, postType, rawTitle, hasText ? sanitizedContent : '',
                    mediaUrlJson, linkUrl, linkPreviewJson, flair,
                    isNsfw, isSpoiler, isOc, crosspostOf, pollEndsAt
                ]
            );
            const postId = insertRes.rows[0].id;

            if (pollOptions.length >= 2) {
                for (let i = 0; i < pollOptions.length; i += 1) {
                    await client.query(
                        'INSERT INTO poll_options (post_id, label, position) VALUES ($1, $2, $3)',
                        [postId, pollOptions[i], i]
                    );
                }
            }

            await client.query(
                'INSERT INTO votes (post_id, user_id, vote_type) VALUES ($1, $2, 1)',
                [postId, userId]
            );
            // Author follows their own post by default so comment notifications arrive automatically
            await client.query(
                'INSERT INTO post_follows (user_id, post_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
                [userId, postId]
            );
            await grantExclusiveAward(client, userId, 'İlk Gönderi');

            if (hasText) {
                await notifyMentions(client, io, {
                    text: req.body.content || '',
                    actorId: userId,
                    actorUsername: req.user.username,
                    postId
                });
            }

            await client.query('COMMIT');
            createdPostId = postId;
        } catch (err) {
            await client.query('ROLLBACK');
            throw err;
        } finally {
            client.release();
        }

        await safeRecordDailyStreak(pool, userId, { io });
        if (io) {
            io.emit('new_post', { id: createdPostId, user_id: userId, community_id: communityId });
        }
        res.status(201).json({ id: createdPostId, message: 'Gönderi paylaşıldı.' });
    } catch (err) {
        next(err);
    }
});

router.put('/:id', authenticateToken, validate({ params: idParamSchema, body: editPostSchema }), async (req, res, next) => {
    const postId = req.validated.params.id;
    const userId = req.user.id;
    const { title, content, flair, is_nsfw, is_spoiler, is_oc } = req.validated.body;

    try {
        const checkResult = await pool.query('SELECT * FROM posts WHERE id = $1', [postId]);
        const post = checkResult.rows[0];
        if (!post) {
            return next(new AppError(404, 'Gönderi bulunamadı.'));
        }
        if (post.user_id !== userId) {
            return next(new AppError(403, 'Bu gönderiyi düzenleme yetkiniz yok.'));
        }

        const nextTitle = title !== undefined ? title : post.title;
        const nextContent = content !== undefined ? sanitizeRichText(content) : post.content;
        const nextFlair = flair !== undefined ? (flair || null) : post.flair;
        const nextNsfw = is_nsfw !== undefined ? is_nsfw : post.is_nsfw;
        const nextSpoiler = is_spoiler !== undefined ? is_spoiler : post.is_spoiler;
        const nextOc = is_oc !== undefined ? is_oc : post.is_oc;

        if (isEmptyRichText(nextContent) && !post.media_url && !post.link_url && post.type !== 'poll' && !post.crosspost_of) {
            return next(new AppError(400, 'Gönderi içeriği tamamen boş bırakılamaz.'));
        }

        await pool.query(
            `UPDATE posts
             SET title = $1, content = $2, flair = $3, is_nsfw = $4, is_spoiler = $5, is_oc = $6,
                 is_edited = TRUE, updated_at = NOW()
             WHERE id = $7`,
            [nextTitle, nextContent, nextFlair, nextNsfw, nextSpoiler, nextOc, postId]
        );

        res.json({ message: 'Gönderi güncellendi.' });
    } catch (err) {
        next(err);
    }
});

router.delete('/:id', authenticateToken, validate({ params: idParamSchema }), async (req, res, next) => {
    const postId = req.validated.params.id;
    const userId = req.user.id;

    try {
        const postRes = await pool.query('SELECT id, user_id, community_id, media_url, type FROM posts WHERE id = $1', [postId]);
        const post = postRes.rows[0];
        if (!post) {
            return next(new AppError(404, 'Gönderi bulunamadı.'));
        }

        const isAllowed = post.user_id === userId || await checkPostCommunityMod(pool, post.community_id, userId);
        if (!isAllowed) {
            return next(new AppError(403, 'Bu gönderiyi silme yetkiniz yok.'));
        }

        await pool.query('DELETE FROM posts WHERE id = $1', [postId]);
        await deleteMediaList(post.media_url, post.type);

        res.json({ message: 'Gönderi silindi.' });
    } catch (err) {
        next(err);
    }
});

router.post('/:id/vote', authenticateToken, validate({ params: idParamSchema, body: voteSchema }), async (req, res, next) => {
    const postId = req.validated.params.id;
    const userId = req.user.id;
    const { voteType } = req.validated.body;

    const client = await pool.connect();
    let committed = false;
    let postOwner = null;
    let karmaChange = 0;
    let finalUserVote = 0;
    let finalScore = 0;
    try {
        await client.query('BEGIN');

        const postRes = await client.query('SELECT user_id, title, is_removed FROM posts WHERE id = $1 FOR UPDATE', [postId]);
        postOwner = postRes.rows[0];
        if (!postOwner || postOwner.is_removed) {
            await client.query('ROLLBACK');
            return next(new AppError(404, 'Gönderi bulunamadı.'));
        }

        const existingRes = await client.query(
            'SELECT vote_type FROM votes WHERE post_id = $1 AND user_id = $2 FOR UPDATE',
            [postId, userId]
        );
        const existingVote = existingRes.rows[0];

        if (existingVote) {
            if (existingVote.vote_type === voteType) {
                await client.query('DELETE FROM votes WHERE post_id = $1 AND user_id = $2', [postId, userId]);
                karmaChange = existingVote.vote_type === 1 ? -1 : 1;
                finalUserVote = 0;
            } else {
                await client.query('UPDATE votes SET vote_type = $1 WHERE post_id = $2 AND user_id = $3', [voteType, postId, userId]);
                karmaChange = voteType === 1 ? 2 : -2;
                finalUserVote = voteType;
            }
        } else {
            await client.query('INSERT INTO votes (post_id, user_id, vote_type) VALUES ($1, $2, $3)', [postId, userId, voteType]);
            karmaChange = voteType;
            finalUserVote = voteType;
        }

        if (karmaChange !== 0 && postOwner.user_id !== userId) {
            const ownerRes = await client.query(
                `UPDATE users
                 SET post_karma = post_karma + $1,
                     karma = karma + $1
                 WHERE id = $2
                 RETURNING karma`,
                [karmaChange, postOwner.user_id]
            );
            if (ownerRes.rows[0] && ownerRes.rows[0].karma >= POPULAR_AUTHOR_KARMA_THRESHOLD) {
                await grantExclusiveAward(client, postOwner.user_id, 'Popüler Yazar');
            }
        }

        const scoreRes = await client.query(
            'SELECT COALESCE(SUM(vote_type), 0)::int AS score FROM votes WHERE post_id = $1',
            [postId]
        );
        finalScore = scoreRes.rows[0].score;

        await client.query('COMMIT');
        committed = true;
    } catch (err) {
        await client.query('ROLLBACK');
        return next(err);
    } finally {
        client.release();
    }

    if (committed) {
        const io = req.app.get('io');
        if (finalUserVote !== 0) {
            await safeRecordDailyStreak(pool, userId, { io });
        }
        if (karmaChange > 0 && finalUserVote === 1 && postOwner.user_id !== userId) {
            await checkAndNotifyVoteMilestone(pool, io, {
                targetType: 'post',
                targetId: postId,
                ownerId: postOwner.user_id,
                actorId: userId,
                score: finalScore,
                postId,
                title: postOwner.title
            });
        }
        res.json({
            score: finalScore,
            user_vote: finalUserVote
        });
    }
});

router.post('/:id/poll/vote', authenticateToken, validate({ params: idParamSchema, body: pollVoteSchema }), async (req, res, next) => {
    const postId = req.validated.params.id;
    const { optionId } = req.validated.body;
    const userId = req.user.id;

    try {
        const postRes = await pool.query('SELECT id, type, poll_ends_at, is_removed FROM posts WHERE id = $1', [postId]);
        const post = postRes.rows[0];
        if (!post || post.is_removed || post.type !== 'poll') {
            return next(new AppError(404, 'Anket bulunamadı.'));
        }
        if (post.poll_ends_at && new Date(post.poll_ends_at).getTime() <= Date.now()) {
            return next(new AppError(400, 'Bu anketin süresi dolmuştur.'));
        }

        const optRes = await pool.query('SELECT id FROM poll_options WHERE id = $1 AND post_id = $2', [optionId, postId]);
        if (optRes.rows.length === 0) {
            return next(new AppError(400, 'Seçenek bu ankete ait değil.'));
        }

        try {
            await pool.query(
                'INSERT INTO poll_votes (post_id, option_id, user_id) VALUES ($1, $2, $3)',
                [postId, optionId, userId]
            );
        } catch (err) {
            if (err && err.code === '23505') {
                return next(new AppError(409, 'Bu ankette zaten oy kullandınız.'));
            }
            throw err;
        }

        const poll = await buildPollSummary(pool, postId, post.poll_ends_at, userId);
        await safeRecordDailyStreak(pool, userId, { io: req.app.get('io') });
        res.json({ poll });
    } catch (err) {
        next(err);
    }
});

router.post('/:id/award', authenticateToken, validate({ params: idParamSchema, body: awardSchema }), async (req, res, next) => {
    const postId = req.validated.params.id;
    const senderId = req.user.id;
    const { awardType, useInventory } = req.validated.body;

    const catalogItem = AWARD_CATALOG[awardType];
    if (!catalogItem) {
        return next(new AppError(400, 'Geçersiz ödül türü.'));
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const postResult = await client.query('SELECT user_id, title, is_removed FROM posts WHERE id = $1 FOR UPDATE', [postId]);
        const post = postResult.rows[0];
        if (!post || post.is_removed) {
            throw new AppError(404, 'Gönderi bulunamadı.');
        }

        if (post.user_id === senderId) {
            throw new AppError(400, 'Kendi gönderinize ödül veremezsiniz.');
        }

        let remainingCoins = null;

        if (useInventory) {
            const checkInv = await client.query(
                'SELECT count FROM user_inventory WHERE user_id = $1 AND award_type = $2 FOR UPDATE',
                [senderId, awardType]
            );
            const inv = checkInv.rows[0];
            if (!inv || inv.count < 1) {
                throw new AppError(400, 'Envanterinizde bu ödül bulunmuyor.');
            }
            await client.query(
                'UPDATE user_inventory SET count = count - 1 WHERE user_id = $1 AND award_type = $2',
                [senderId, awardType]
            );
            const cRes = await client.query('SELECT coins FROM users WHERE id = $1', [senderId]);
            remainingCoins = cRes.rows[0]?.coins ?? 0;
        } else {
            const userResult = await client.query('SELECT coins FROM users WHERE id = $1 FOR UPDATE', [senderId]);
            const sender = userResult.rows[0];
            if (!sender || sender.coins < catalogItem.cost) {
                throw new AppError(400, 'Yetersiz Coin.');
            }
            const upd = await client.query(
                'UPDATE users SET coins = coins - $1 WHERE id = $2 RETURNING coins',
                [catalogItem.cost, senderId]
            );
            remainingCoins = upd.rows[0].coins;

            if (catalogItem.recipientCoins > 0) {
                await client.query(
                    'UPDATE users SET coins = coins + $1 WHERE id = $2',
                    [catalogItem.recipientCoins, post.user_id]
                );
            }
        }

        await client.query(
            'INSERT INTO post_awards (post_id, sender_id, award_type, cost) VALUES ($1, $2, $3, $4)',
            [postId, senderId, awardType, useInventory ? 0 : catalogItem.cost]
        );

        await client.query(
            `INSERT INTO user_inventory (user_id, award_type, count)
             VALUES ($1, $2, 1)
             ON CONFLICT (user_id, award_type)
             DO UPDATE SET count = user_inventory.count + 1`,
            [post.user_id, awardType]
        );

        const io = req.app.get('io');
        await createNotification(client, io, {
            userId: post.user_id,
            actorId: senderId,
            type: 'award',
            postId,
            message: `${req.user.username} gönderine ${awardType} ödülü verdi!`
        });

        const awardsRes = await client.query(
            `SELECT award_type, COUNT(*)::int AS count
             FROM post_awards
             WHERE post_id = $1
             GROUP BY award_type`,
            [postId]
        );

        await client.query('COMMIT');
        res.json({
            message: 'Ödül başarıyla gönderildi.',
            remainingCoins,
            awards: awardsRes.rows.map((a) => ({
                ...a,
                icon: AWARD_CATALOG[a.award_type]?.icon || 'bi-trophy-fill',
                tier: AWARD_CATALOG[a.award_type]?.tier || 'gold'
            }))
        });
    } catch (err) {
        await client.query('ROLLBACK');
        next(err);
    } finally {
        client.release();
    }
});

router.post('/:id/save', authenticateToken, validate({ params: idParamSchema }), async (req, res, next) => {
    const postId = req.validated.params.id;
    const userId = req.user.id;

    try {
        const postRes = await pool.query('SELECT id FROM posts WHERE id = $1', [postId]);
        if (postRes.rows.length === 0) {
            return next(new AppError(404, 'Gönderi bulunamadı.'));
        }

        const existing = await pool.query(
            'SELECT id FROM saved_posts WHERE user_id = $1 AND post_id = $2',
            [userId, postId]
        );

        let saved;
        if (existing.rows.length > 0) {
            await pool.query('DELETE FROM saved_posts WHERE user_id = $1 AND post_id = $2', [userId, postId]);
            saved = false;
        } else {
            await pool.query('INSERT INTO saved_posts (user_id, post_id) VALUES ($1, $2)', [userId, postId]);
            saved = true;
        }

        res.json({ saved });
    } catch (err) {
        next(err);
    }
});

router.post('/:id/follow', authenticateToken, validate({ params: idParamSchema }), async (req, res, next) => {
    const postId = req.validated.params.id;
    const userId = req.user.id;

    try {
        const postRes = await pool.query('SELECT id FROM posts WHERE id = $1 AND is_removed = FALSE', [postId]);
        if (postRes.rows.length === 0) {
            return next(new AppError(404, 'Gönderi bulunamadı.'));
        }

        const existing = await pool.query(
            'SELECT id FROM post_follows WHERE user_id = $1 AND post_id = $2',
            [userId, postId]
        );

        let following;
        if (existing.rows.length > 0) {
            await pool.query('DELETE FROM post_follows WHERE user_id = $1 AND post_id = $2', [userId, postId]);
            following = false;
        } else {
            await pool.query(
                'INSERT INTO post_follows (user_id, post_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
                [userId, postId]
            );
            following = true;
        }

        const countRes = await pool.query(
            'SELECT COUNT(*)::int AS count FROM post_follows WHERE post_id = $1',
            [postId]
        );
        res.json({ following, followerCount: countRes.rows[0]?.count || 0 });
    } catch (err) {
        next(err);
    }
});

router.post('/:id/hide', authenticateToken, validate({ params: idParamSchema }), async (req, res, next) => {
    const postId = req.validated.params.id;
    const userId = req.user.id;

    try {
        const postRes = await pool.query('SELECT id FROM posts WHERE id = $1', [postId]);
        if (postRes.rows.length === 0) {
            return next(new AppError(404, 'Gönderi bulunamadı.'));
        }

        const existing = await pool.query(
            'SELECT id FROM hidden_posts WHERE user_id = $1 AND post_id = $2',
            [userId, postId]
        );

        let hidden;
        if (existing.rows.length > 0) {
            await pool.query('DELETE FROM hidden_posts WHERE id = $1', [existing.rows[0].id]);
            hidden = false;
        } else {
            await pool.query('INSERT INTO hidden_posts (user_id, post_id) VALUES ($1, $2)', [userId, postId]);
            hidden = true;
        }
        res.json({ hidden });
    } catch (err) {
        next(err);
    }
});

router.post('/:id/pin', authenticateToken, validate({ params: idParamSchema }), async (req, res, next) => {
    const postId = req.validated.params.id;
    const client = await pool.connect();

    try {
        await client.query('BEGIN');
        const postRes = await client.query('SELECT id, community_id, is_pinned FROM posts WHERE id = $1 FOR UPDATE', [postId]);
        const post = postRes.rows[0];
        if (!post) throw new AppError(404, 'Gönderi bulunamadı.');
        if (!post.community_id) throw new AppError(400, 'Yalnızca topluluk gönderileri sabitlenebilir.');

        const isMod = await checkPostCommunityMod(client, post.community_id, req.user.id);
        if (!isMod) throw new AppError(403, 'Bu işlem için moderatör yetkisi gereklidir.');

        const nextPinned = !post.is_pinned;
        if (nextPinned) {
            const pinnedRes = await client.query(
                `SELECT id FROM posts WHERE community_id = $1 AND is_pinned = TRUE ORDER BY created_at ASC`,
                [post.community_id]
            );
            if (pinnedRes.rows.length >= 2) {
                await client.query('UPDATE posts SET is_pinned = FALSE WHERE id = $1', [pinnedRes.rows[0].id]);
            }
        }

        await client.query('UPDATE posts SET is_pinned = $1 WHERE id = $2', [nextPinned, postId]);
        await client.query('COMMIT');
        await logModAction(client, {
            communityId: post.community_id,
            moderatorId: req.user.id,
            action: nextPinned ? 'pin_post' : 'unpin_post',
            targetType: 'post',
            targetId: postId,
            details: `Gönderi #${postId}`
        });
        res.json({ is_pinned: nextPinned });
    } catch (err) {
        await client.query('ROLLBACK');
        next(err);
    } finally {
        client.release();
    }
});

router.post('/:id/lock', authenticateToken, validate({ params: idParamSchema }), async (req, res, next) => {
    const postId = req.validated.params.id;
    try {
        const postRes = await pool.query('SELECT id, community_id, is_locked FROM posts WHERE id = $1', [postId]);
        const post = postRes.rows[0];
        if (!post) return next(new AppError(404, 'Gönderi bulunamadı.'));

        const isMod = await checkPostCommunityMod(pool, post.community_id, req.user.id);
        if (!isMod) return next(new AppError(403, 'Bu işlem için moderatör yetkisi gereklidir.'));

        const nextLocked = !post.is_locked;
        await pool.query('UPDATE posts SET is_locked = $1 WHERE id = $2', [nextLocked, postId]);
        if (post.community_id) {
            await logModAction(pool, {
                communityId: post.community_id,
                moderatorId: req.user.id,
                action: nextLocked ? 'lock_post' : 'unlock_post',
                targetType: 'post',
                targetId: postId,
                details: `Gönderi #${postId}`
            });
        }
        res.json({ is_locked: nextLocked });
    } catch (err) {
        next(err);
    }
});

router.post('/:id/remove', authenticateToken, validate({ params: idParamSchema, body: removePostSchema }), async (req, res, next) => {
    const postId = req.validated.params.id;
    const { restore, reason } = req.validated.body;

    try {
        const postRes = await pool.query('SELECT id, community_id FROM posts WHERE id = $1', [postId]);
        const post = postRes.rows[0];
        if (!post) return next(new AppError(404, 'Gönderi bulunamadı.'));

        const isMod = await checkPostCommunityMod(pool, post.community_id, req.user.id);
        if (!isMod) return next(new AppError(403, 'Bu işlem için moderatör yetkisi gereklidir.'));

        if (restore) {
            await pool.query('UPDATE posts SET is_removed = FALSE, removed_reason = NULL WHERE id = $1', [postId]);
            if (post.community_id) {
                await logModAction(pool, {
                    communityId: post.community_id,
                    moderatorId: req.user.id,
                    action: 'restore_post',
                    targetType: 'post',
                    targetId: postId,
                    details: `Gönderi #${postId}`
                });
            }
            return res.json({ is_removed: false });
        }

        await pool.query(
            'UPDATE posts SET is_removed = TRUE, is_pinned = FALSE, removed_reason = $1 WHERE id = $2',
            [reason || 'Moderatör tarafından kaldırıldı.', postId]
        );
        if (post.community_id) {
            await logModAction(pool, {
                communityId: post.community_id,
                moderatorId: req.user.id,
                action: 'remove_post',
                targetType: 'post',
                targetId: postId,
                details: reason || `Gönderi #${postId}`
            });
        }
        res.json({ is_removed: true });
    } catch (err) {
        next(err);
    }
});

router.post('/:id/report', authenticateToken, validate({ params: idParamSchema, body: reportSchema }), async (req, res, next) => {
    const postId = req.validated.params.id;
    const { reason } = req.validated.body;

    try {
        const postRes = await pool.query('SELECT id FROM posts WHERE id = $1', [postId]);
        if (postRes.rows.length === 0) {
            return next(new AppError(404, 'Gönderi bulunamadı.'));
        }

        await pool.query(
            `INSERT INTO reports (reporter_id, target_type, target_id, reason)
             VALUES ($1, 'post', $2, $3)`,
            [req.user.id, postId, reason]
        );

        res.status(201).json({ message: 'Şikayetiniz alındı. Teşekkürler.' });
    } catch (err) {
        next(err);
    }
});

module.exports = router;
