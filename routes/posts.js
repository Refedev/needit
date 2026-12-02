const express = require('express');
const { z } = require('zod');
const { pool } = require('../db/database');
const { authenticateToken, optionalAuth } = require('../middleware/auth');
const { validate, idParamSchema } = require('../middleware/validate');
const { upload, uploadBufferToCloudinary, deleteMediaList } = require('../config/cloudinary');
const { AWARD_CATALOG, EXCLUSIVE_AWARDS, POPULAR_AUTHOR_KARMA_THRESHOLD, grantExclusiveAward } = require('../config/awards');
const { sanitizeRichText, isEmptyRichText, validateHttpUrl, parseMediaList } = require('../utils/sanitize');
const { createNotification } = require('../utils/notifications');
const AppError = require('../utils/AppError');

const router = express.Router();

const listPostsQuerySchema = z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(15),
    sort: z.enum(['hot', 'new', 'top']).default('hot'),
    timeframe: z.enum(['day', 'week', 'month', 'all']).default('all'),
    community: z.string().trim().toLowerCase().max(32).optional(),
    q: z.string().trim().max(120).optional(),
    feed: z.enum(['all', 'subscribed']).default('all')
});

const voteSchema = z.object({
    voteType: z.union([z.literal(1), z.literal(-1)], {
        error: 'Oy değeri yalnızca 1 veya -1 olabilir.'
    })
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
    flair: z.string().trim().max(50).nullable().optional()
});

function formatPostRow(row) {
    return {
        ...row,
        score: Number(row.score || 0),
        comment_count: Number(row.comment_count || 0),
        award_count: Number(row.award_count || 0),
        user_vote: row.user_vote !== null && row.user_vote !== undefined ? Number(row.user_vote) : 0,
        is_saved: Boolean(row.is_saved),
        is_edited: Boolean(row.is_edited),
        media: parseMediaList(row.media_url, row.type)
    };
}

router.get('/awards/catalog', (_req, res) => {
    res.json({
        awards: Object.values(AWARD_CATALOG),
        exclusiveAwards: Object.values(EXCLUSIVE_AWARDS)
    });
});

router.get('/', optionalAuth, validate({ query: listPostsQuerySchema }), async (req, res, next) => {
    const { page, limit, sort, timeframe, community, q, feed } = req.validated.query;
    const userId = req.user ? req.user.id : null;
    const offset = (page - 1) * limit;

    try {
        if (feed === 'subscribed' && !userId) {
            return res.json({
                posts: [],
                pagination: { page, limit, total: 0, totalPages: 0, hasMore: false }
            });
        }

        const filterParams = [];
        const conditions = [];

        if (community) {
            filterParams.push(community);
            conditions.push(`c.name = $${filterParams.length}`);
        }

        if (feed === 'subscribed' && userId) {
            filterParams.push(userId);
            conditions.push(`p.community_id IN (SELECT community_id FROM community_members WHERE user_id = $${filterParams.length})`);
        }

        if (q) {
            filterParams.push(`%${q}%`);
            const idx = filterParams.length;
            conditions.push(`(p.title ILIKE $${idx} OR p.content ILIKE $${idx} OR u.username ILIKE $${idx} OR COALESCE(c.name, '') ILIKE $${idx})`);
        }

        if (sort === 'top' && timeframe !== 'all') {
            const intervals = {
                day: '1 day',
                week: '7 days',
                month: '30 days'
            };
            conditions.push(`p.created_at >= NOW() - INTERVAL '${intervals[timeframe]}'`);
        }

        const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

        let orderBySql = 'p.created_at DESC';
        if (sort === 'top') {
            orderBySql = 'score DESC, p.created_at DESC';
        } else if (sort === 'hot') {
            orderBySql = `((COALESCE(v_agg.score, 0) + 1)::float / POWER(GREATEST(EXTRACT(EPOCH FROM (NOW() - p.created_at)) / 3600.0, 0) + 2, 1.5)) DESC, p.created_at DESC`;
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

        const userIdx = filterParams.length + 1;
        const limitIdx = filterParams.length + 2;
        const offsetIdx = filterParams.length + 3;
        const listParams = [...filterParams, userId, limit, offset];

        const listSql = `
            SELECT
                p.id,
                p.user_id,
                p.type,
                p.title,
                p.content,
                p.media_url,
                p.link_url,
                p.flair,
                p.community_id,
                p.is_edited,
                p.created_at,
                p.updated_at,
                u.username,
                u.avatar_url,
                c.name AS community_name,
                c.display_name AS community_display_name,
                c.banner_color AS community_banner_color,
                COALESCE(v_agg.score, 0)::int AS score,
                COALESCE(cm_agg.comment_count, 0)::int AS comment_count,
                COALESCE(pa_agg.award_count, 0)::int AS award_count,
                COALESCE(my_v.vote_type, 0)::int AS user_vote,
                CASE WHEN $${userIdx}::int IS NOT NULL AND sp.id IS NOT NULL THEN TRUE ELSE FALSE END AS is_saved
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
                GROUP BY post_id
            ) cm_agg ON cm_agg.post_id = p.id
            LEFT JOIN (
                SELECT post_id, COUNT(*)::int AS award_count
                FROM post_awards
                GROUP BY post_id
            ) pa_agg ON pa_agg.post_id = p.id
            LEFT JOIN votes my_v ON my_v.post_id = p.id AND my_v.user_id = $${userIdx}
            LEFT JOIN saved_posts sp ON sp.post_id = p.id AND sp.user_id = $${userIdx}
            ${whereSql}
            ORDER BY ${orderBySql}
            LIMIT $${limitIdx} OFFSET $${offsetIdx}
        `;

        const result = await pool.query(listSql, listParams);
        const posts = result.rows.map(formatPostRow);

        res.json({
            posts,
            pagination: {
                page,
                limit,
                total,
                totalPages: Math.ceil(total / limit),
                hasMore: offset + posts.length < total
            }
        });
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
                COALESCE((SELECT SUM(vote_type)::int FROM votes WHERE post_id = p.id), 0) AS score,
                COALESCE((SELECT COUNT(*)::int FROM comments WHERE post_id = p.id), 0) AS comment_count,
                COALESCE((SELECT vote_type::int FROM votes WHERE post_id = p.id AND user_id = $2), 0) AS user_vote,
                CASE WHEN $2::int IS NOT NULL AND EXISTS(SELECT 1 FROM saved_posts WHERE post_id = p.id AND user_id = $2) THEN TRUE ELSE FALSE END AS is_saved,
                CASE WHEN $2::int IS NOT NULL AND p.community_id IS NOT NULL AND EXISTS(
                    SELECT 1 FROM community_members WHERE community_id = p.community_id AND user_id = $2 AND role IN ('admin', 'moderator')
                ) THEN TRUE ELSE FALSE END AS is_moderator
             FROM posts p
             JOIN users u ON p.user_id = u.id
             LEFT JOIN communities c ON p.community_id = c.id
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

        const post = formatPostRow(row);
        post.awards = awardsResult.rows.map((a) => ({
            ...a,
            icon: AWARD_CATALOG[a.award_type]?.icon || '🏆'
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
            communityId = parsedId;
        }

        const flair = typeof req.body.flair === 'string' && req.body.flair.trim()
            ? req.body.flair.trim().slice(0, 50)
            : null;

        let linkUrl = null;
        if (typeof req.body.link_url === 'string' && req.body.link_url.trim()) {
            linkUrl = validateHttpUrl(req.body.link_url);
        }

        const sanitizedContent = sanitizeRichText(req.body.content || '');
        const hasText = !isEmptyRichText(sanitizedContent);
        const files = Array.isArray(req.files) ? req.files : [];

        if (!hasText && files.length === 0 && !linkUrl) {
            return next(new AppError(400, 'Gönderi için metin, medya veya bağlantı eklemelisiniz.'));
        }

        const uploadedMedia = [];
        for (const file of files) {
            const uploaded = await uploadBufferToCloudinary(file, 'needit_uploads');
            uploadedMedia.push(uploaded);
        }

        let postType = 'text';
        if (uploadedMedia.length > 0) {
            const hasVideo = uploadedMedia.some((m) => m.type === 'video');
            const hasImage = uploadedMedia.some((m) => m.type === 'image');
            postType = hasVideo && !hasImage ? 'video' : 'image';
        } else if (linkUrl) {
            postType = 'link';
        }

        const mediaUrlJson = uploadedMedia.length > 0 ? JSON.stringify(uploadedMedia) : null;

        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const insertRes = await client.query(
                `INSERT INTO posts (user_id, community_id, type, title, content, media_url, link_url, flair)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                 RETURNING id`,
                [userId, communityId, postType, rawTitle, hasText ? sanitizedContent : '', mediaUrlJson, linkUrl, flair]
            );
            const postId = insertRes.rows[0].id;

            await client.query(
                'INSERT INTO votes (post_id, user_id, vote_type) VALUES ($1, $2, 1)',
                [postId, userId]
            );
            await grantExclusiveAward(client, userId, 'İlk Gönderi');

            await client.query('COMMIT');
            res.status(201).json({ id: postId, message: 'Gönderi paylaşıldı.' });
        } catch (err) {
            await client.query('ROLLBACK');
            throw err;
        } finally {
            client.release();
        }
    } catch (err) {
        next(err);
    }
});

router.put('/:id', authenticateToken, validate({ params: idParamSchema, body: editPostSchema }), async (req, res, next) => {
    const postId = req.validated.params.id;
    const userId = req.user.id;
    const { title, content, flair } = req.validated.body;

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

        if (isEmptyRichText(nextContent) && !post.media_url && !post.link_url) {
            return next(new AppError(400, 'Gönderi içeriği tamamen boş bırakılamaz.'));
        }

        await pool.query(
            'UPDATE posts SET title = $1, content = $2, flair = $3, is_edited = TRUE, updated_at = NOW() WHERE id = $4',
            [nextTitle, nextContent, nextFlair, postId]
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

        let isAllowed = post.user_id === userId;
        if (!isAllowed && post.community_id) {
            const modRes = await pool.query(
                `SELECT role FROM community_members
                 WHERE community_id = $1 AND user_id = $2 AND role IN ('admin', 'moderator')`,
                [post.community_id, userId]
            );
            isAllowed = modRes.rows.length > 0;
        }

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
    try {
        await client.query('BEGIN');

        const postRes = await client.query('SELECT user_id FROM posts WHERE id = $1 FOR UPDATE', [postId]);
        const postOwner = postRes.rows[0];
        if (!postOwner) {
            await client.query('ROLLBACK');
            return next(new AppError(404, 'Gönderi bulunamadı.'));
        }

        const existingRes = await client.query(
            'SELECT vote_type FROM votes WHERE post_id = $1 AND user_id = $2 FOR UPDATE',
            [postId, userId]
        );
        const existingVote = existingRes.rows[0];

        let karmaChange = 0;
        let finalUserVote = 0;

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
                'UPDATE users SET karma = karma + $1 WHERE id = $2 RETURNING karma',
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

        await client.query('COMMIT');
        res.json({
            score: scoreRes.rows[0].score,
            user_vote: finalUserVote
        });
    } catch (err) {
        await client.query('ROLLBACK');
        next(err);
    } finally {
        client.release();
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

        const postResult = await client.query('SELECT user_id, title FROM posts WHERE id = $1 FOR UPDATE', [postId]);
        const post = postResult.rows[0];
        if (!post) {
            throw new AppError(404, 'Gönderi bulunamadı.');
        }

        if (post.user_id === senderId) {
            throw new AppError(400, 'Kendi gönderinize ödül veremezsiniz.');
        }

        let remainingKarma = null;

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
            const kRes = await client.query('SELECT karma FROM users WHERE id = $1', [senderId]);
            remainingKarma = kRes.rows[0]?.karma ?? 0;
        } else {
            const userResult = await client.query('SELECT karma FROM users WHERE id = $1 FOR UPDATE', [senderId]);
            const sender = userResult.rows[0];
            if (!sender || sender.karma < catalogItem.cost) {
                throw new AppError(400, 'Yetersiz Karma.');
            }
            const upd = await client.query(
                'UPDATE users SET karma = karma - $1 WHERE id = $2 RETURNING karma',
                [catalogItem.cost, senderId]
            );
            remainingKarma = upd.rows[0].karma;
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
            message: `${req.user.username} gönderine ${catalogItem.icon} ${awardType} ödülü verdi!`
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
            remainingKarma,
            awards: awardsRes.rows.map((a) => ({
                ...a,
                icon: AWARD_CATALOG[a.award_type]?.icon || '🏆'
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
