const express = require('express');
const { z } = require('zod');
const { pool } = require('../db/database');
const { authenticateToken, optionalAuth } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { stripHtml } = require('../utils/sanitize');
const { slugify } = require('../utils/slug');
const { enrichPosts } = require('../utils/postQueries');
const { EXCLUSIVE_AWARDS, POPULAR_AUTHOR_KARMA_THRESHOLD } = require('../config/awards');
const { createNotification } = require('../utils/notifications');
const { computeEffectiveStreak, recordDailyStreak } = require('../utils/retention');
const AppError = require('../utils/AppError');

const router = express.Router();

const paginationQuerySchema = z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(15)
});

const searchUsersQuerySchema = z.object({
    q: z.string().trim().max(100).optional().default(''),
    limit: z.coerce.number().int().min(1).max(50).default(20)
});

const bioSchema = z.object({
    bio: z.string().trim().max(300, 'Biyografi en fazla 300 karakter olabilir.')
});

function isCakeDay(createdAt) {
    if (!createdAt) return false;
    const created = new Date(createdAt);
    const now = new Date();
    return (
        created.getUTCMonth() === now.getUTCMonth() &&
        created.getUTCDate() === now.getUTCDate() &&
        created.getUTCFullYear() < now.getUTCFullYear()
    );
}

async function fetchUserPostCollection({ joinSql = '', whereSql, orderBySql, filterParams, currentUserId, page, limit }) {
    const offset = (page - 1) * limit;

    const countRes = await pool.query(
        `SELECT COUNT(*)::int AS total
         FROM posts p
         JOIN users u ON p.user_id = u.id
         ${joinSql}
         WHERE ${whereSql}`,
        filterParams
    );
    const total = countRes.rows[0].total;

    const userIdx = filterParams.length + 1;
    const limitIdx = filterParams.length + 2;
    const offsetIdx = filterParams.length + 3;

    const result = await pool.query(
        `SELECT
            p.*,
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
            CASE WHEN $${userIdx}::int IS NOT NULL AND sp_chk.id IS NOT NULL THEN TRUE ELSE FALSE END AS is_saved,
            CASE WHEN $${userIdx}::int IS NOT NULL AND pf_chk.id IS NOT NULL THEN TRUE ELSE FALSE END AS is_following,
            CASE WHEN $${userIdx}::int IS NOT NULL AND hp_chk.id IS NOT NULL THEN TRUE ELSE FALSE END AS is_hidden
         FROM posts p
         JOIN users u ON p.user_id = u.id
         LEFT JOIN communities c ON p.community_id = c.id
         ${joinSql}
         LEFT JOIN (SELECT post_id, SUM(vote_type)::int AS score FROM votes GROUP BY post_id) v_agg ON v_agg.post_id = p.id
         LEFT JOIN (SELECT post_id, COUNT(*)::int AS comment_count FROM comments WHERE is_deleted = FALSE GROUP BY post_id) cm_agg ON cm_agg.post_id = p.id
         LEFT JOIN (SELECT post_id, COUNT(*)::int AS award_count FROM post_awards GROUP BY post_id) pa_agg ON pa_agg.post_id = p.id
         LEFT JOIN votes my_v ON my_v.post_id = p.id AND my_v.user_id = $${userIdx}
         LEFT JOIN saved_posts sp_chk ON sp_chk.post_id = p.id AND sp_chk.user_id = $${userIdx}
         LEFT JOIN post_follows pf_chk ON pf_chk.post_id = p.id AND pf_chk.user_id = $${userIdx}
         LEFT JOIN hidden_posts hp_chk ON hp_chk.post_id = p.id AND hp_chk.user_id = $${userIdx}
         WHERE ${whereSql}
         ORDER BY ${orderBySql}
         LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        [...filterParams, currentUserId, limit, offset]
    );

    const posts = await enrichPosts(pool, result.rows, currentUserId);
    return {
        posts,
        pagination: {
            page,
            limit,
            total,
            totalPages: Math.ceil(total / limit),
            hasMore: offset + posts.length < total
        }
    };
}

router.get('/search', optionalAuth, validate({ query: searchUsersQuerySchema }), async (req, res, next) => {
    const { q, limit } = req.validated.query;
    const currentUserId = req.user ? req.user.id : null;

    try {
        const params = [`%${q}%`, currentUserId, limit];
        const result = await pool.query(
            `SELECT u.id, u.username, u.avatar_url, u.bio, u.karma::int AS karma,
                    (SELECT COUNT(*)::int FROM user_follows WHERE following_id = u.id) AS follower_count,
                    CASE WHEN $2::int IS NOT NULL AND EXISTS(
                        SELECT 1 FROM user_follows WHERE follower_id = $2 AND following_id = u.id
                    ) THEN TRUE ELSE FALSE END AS is_following
             FROM users u
             WHERE (u.username ILIKE $1 OR COALESCE(u.bio, '') ILIKE $1)
             ORDER BY u.karma DESC, u.username ASC
             LIMIT $3`,
            params
        );
        res.json(result.rows);
    } catch (err) {
        next(err);
    }
});

router.get('/me/saved', authenticateToken, validate({ query: paginationQuerySchema }), async (req, res, next) => {
    const { page, limit } = req.validated.query;
    try {
        const data = await fetchUserPostCollection({
            joinSql: 'JOIN saved_posts sp ON sp.post_id = p.id',
            whereSql: 'sp.user_id = $1 AND p.is_removed = FALSE',
            orderBySql: 'sp.created_at DESC',
            filterParams: [req.user.id],
            currentUserId: req.user.id,
            page,
            limit
        });
        res.json(data);
    } catch (err) {
        next(err);
    }
});

router.get('/me/upvoted', authenticateToken, validate({ query: paginationQuerySchema }), async (req, res, next) => {
    const { page, limit } = req.validated.query;
    try {
        const data = await fetchUserPostCollection({
            joinSql: 'JOIN votes uv ON uv.post_id = p.id',
            whereSql: 'uv.user_id = $1 AND uv.vote_type = 1 AND p.is_removed = FALSE',
            orderBySql: 'uv.created_at DESC',
            filterParams: [req.user.id],
            currentUserId: req.user.id,
            page,
            limit
        });
        res.json(data);
    } catch (err) {
        next(err);
    }
});

router.get('/me/downvoted', authenticateToken, validate({ query: paginationQuerySchema }), async (req, res, next) => {
    const { page, limit } = req.validated.query;
    try {
        const data = await fetchUserPostCollection({
            joinSql: 'JOIN votes dv ON dv.post_id = p.id',
            whereSql: 'dv.user_id = $1 AND dv.vote_type = -1 AND p.is_removed = FALSE',
            orderBySql: 'dv.created_at DESC',
            filterParams: [req.user.id],
            currentUserId: req.user.id,
            page,
            limit
        });
        res.json(data);
    } catch (err) {
        next(err);
    }
});

router.get('/me/hidden', authenticateToken, validate({ query: paginationQuerySchema }), async (req, res, next) => {
    const { page, limit } = req.validated.query;
    try {
        const data = await fetchUserPostCollection({
            joinSql: 'JOIN hidden_posts hp ON hp.post_id = p.id',
            whereSql: 'hp.user_id = $1 AND p.is_removed = FALSE',
            orderBySql: 'hp.created_at DESC',
            filterParams: [req.user.id],
            currentUserId: req.user.id,
            page,
            limit
        });
        res.json(data);
    } catch (err) {
        next(err);
    }
});

router.post('/me/streak/checkin', authenticateToken, async (req, res, next) => {
    try {
        const streak = await recordDailyStreak(pool, req.user.id, { io: req.app.get('io') });
        if (!streak) {
            return next(new AppError(401, 'Kullanıcı oturumu geçersiz.'));
        }
        res.json({ streak });
    } catch (err) {
        next(err);
    }
});

router.put('/me/bio', authenticateToken, validate({ body: bioSchema }), async (req, res, next) => {
    const { bio } = req.validated.body;
    try {
        await pool.query('UPDATE users SET bio = $1 WHERE id = $2', [bio, req.user.id]);
        res.json({ message: 'Biyografi güncellendi.', bio });
    } catch (err) {
        next(err);
    }
});

router.get('/profile/:username', optionalAuth, async (req, res, next) => {
    const currentUserId = req.user ? req.user.id : null;
    try {
        const result = await pool.query(
            `SELECT
                u.id,
                u.username,
                u.karma::int AS karma,
                u.post_karma::int AS post_karma,
                u.comment_karma::int AS comment_karma,
                u.coins::int AS coins,
                u.avatar_url,
                u.avatar_config,
                u.bio,
                u.created_at,
                u.streak_current,
                u.streak_longest,
                TO_CHAR(u.streak_last_active_date, 'YYYY-MM-DD') AS streak_last_active_date,
                (SELECT COUNT(*)::int FROM posts WHERE user_id = u.id AND is_removed = FALSE) AS post_count,
                (SELECT COUNT(*)::int FROM comments WHERE user_id = u.id AND is_deleted = FALSE) AS comment_count,
                (SELECT COUNT(*)::int FROM communities WHERE creator_id = u.id) AS created_communities_count,
                (SELECT COUNT(*)::int FROM user_follows WHERE following_id = u.id) AS follower_count,
                (SELECT COUNT(*)::int FROM user_follows WHERE follower_id = u.id) AS following_count,
                CASE WHEN $2::int IS NOT NULL AND EXISTS(SELECT 1 FROM user_follows WHERE follower_id = $2 AND following_id = u.id) THEN TRUE ELSE FALSE END AS is_following,
                CASE WHEN $2::int IS NOT NULL AND EXISTS(SELECT 1 FROM user_blocks WHERE blocker_id = $2 AND blocked_id = u.id) THEN TRUE ELSE FALSE END AS is_blocked
             FROM users u
             WHERE u.username = $1`,
            [req.params.username, currentUserId]
        );
        const user = result.rows[0];
        if (!user) {
            return next(new AppError(404, 'Kullanıcı bulunamadı.'));
        }

        if (currentUserId !== user.id) {
            delete user.coins;
        }

        const awardsRes = await pool.query(
            'SELECT award_type, created_at FROM user_exclusive_awards WHERE user_id = $1 ORDER BY created_at ASC',
            [user.id]
        );
        user.exclusiveAwards = awardsRes.rows.map((a) => ({
            award_type: a.award_type,
            icon: EXCLUSIVE_AWARDS[a.award_type]?.icon || 'bi-patch-check-fill',
            tier: EXCLUSIVE_AWARDS[a.award_type]?.tier || 'primary',
            description: EXCLUSIVE_AWARDS[a.award_type]?.description || ''
        }));

        const earnedSet = new Set(awardsRes.rows.map((a) => a.award_type));
        const streak = computeEffectiveStreak(user);
        user.streak = streak;
        user.streak_current = streak.current;
        user.streak_longest = streak.longest;
        user.streak_active_today = streak.active_today;
        delete user.streak_last_active_date;

        const postCount = Number(user.post_count || 0);
        const commentCount = Number(user.comment_count || 0);
        const createdComms = Number(user.created_communities_count || 0);
        const karmaVal = Number(user.karma || 0);
        const clampedKarma = Math.min(Math.max(karmaVal, 0), POPULAR_AUTHOR_KARMA_THRESHOLD);
        const firstPostDone = earnedSet.has('İlk Gönderi') || postCount >= 1;
        const commentsDone = commentCount >= 5;
        const founderDone = earnedSet.has('Topluluk Kurucusu') || createdComms >= 1;
        const popularDone = earnedSet.has('Popüler Yazar') || karmaVal >= POPULAR_AUTHOR_KARMA_THRESHOLD;

        user.milestones = [
            {
                key: 'first_post',
                title: 'İlk Gönderi',
                icon: 'bi-rocket-takeoff-fill',
                reward: '+25 Coin',
                current: Math.min(postCount, 1),
                target: 1,
                pct: firstPostDone ? 100 : 0,
                unlocked: firstPostDone,
                hint: firstPostDone ? 'Tamamlandı' : 'İlk gönderini paylaş'
            },
            {
                key: 'first_5_comments',
                title: 'Aktif Yorumcu',
                icon: 'bi-chat-dots-fill',
                reward: '5 Yorum',
                current: Math.min(commentCount, 5),
                target: 5,
                pct: Math.min(100, Math.round((Math.min(commentCount, 5) / 5) * 100)),
                unlocked: commentsDone,
                hint: commentsDone ? 'Tamamlandı' : `${Math.max(0, 5 - commentCount)} yorum kaldı`
            },
            {
                key: 'community_founder',
                title: 'Topluluk Kurucusu',
                icon: 'bi-bank2',
                reward: '+50 Coin',
                current: Math.min(createdComms, 1),
                target: 1,
                pct: founderDone ? 100 : 0,
                unlocked: founderDone,
                hint: founderDone ? 'Tamamlandı' : 'İlk topluluğunu kur'
            },
            {
                key: 'popular_author',
                title: 'Popüler Yazar',
                icon: 'bi-stars',
                reward: '+150 Coin',
                current: clampedKarma,
                target: POPULAR_AUTHOR_KARMA_THRESHOLD,
                pct: Math.min(100, Math.round((clampedKarma / POPULAR_AUTHOR_KARMA_THRESHOLD) * 100)),
                unlocked: popularDone,
                hint: popularDone ? 'Tamamlandı' : `${Math.max(0, POPULAR_AUTHOR_KARMA_THRESHOLD - karmaVal)} karma kaldı`
            },
            {
                key: 'streak_7_days',
                title: '7 Günlük Seri',
                icon: 'bi-fire',
                reward: '7 Gün',
                current: Math.min(streak.longest, 7),
                target: 7,
                pct: Math.min(100, Math.round((Math.min(streak.longest, 7) / 7) * 100)),
                unlocked: streak.longest >= 7,
                hint: streak.longest >= 7 ? 'Tamamlandı' : `${Math.max(0, 7 - streak.longest)} gün kaldı`
            }
        ];
        user.is_cake_day = isCakeDay(user.created_at);

        res.json(user);
    } catch (err) {
        next(err);
    }
});

router.get('/profile/:username/overview', optionalAuth, validate({ query: paginationQuerySchema }), async (req, res, next) => {
    const { page, limit } = req.validated.query;
    const offset = (page - 1) * limit;
    const currentUserId = req.user ? req.user.id : null;

    try {
        const userRes = await pool.query('SELECT id FROM users WHERE username = $1', [req.params.username]);
        const target = userRes.rows[0];
        if (!target) return next(new AppError(404, 'Kullanıcı bulunamadı.'));

        const feedRes = await pool.query(
            `SELECT * FROM (
                SELECT 'post'::text AS item_type, p.id AS item_id, p.created_at
                FROM posts p
                WHERE p.user_id = $1 AND p.is_removed = FALSE
                UNION ALL
                SELECT 'comment'::text AS item_type, c.id AS item_id, c.created_at
                FROM comments c
                JOIN posts p ON c.post_id = p.id
                WHERE c.user_id = $1 AND c.is_deleted = FALSE AND p.is_removed = FALSE
             ) combined
             ORDER BY created_at DESC
             LIMIT $2 OFFSET $3`,
            [target.id, limit, offset]
        );

        const postIds = feedRes.rows.filter((r) => r.item_type === 'post').map((r) => r.item_id);
        const commentIds = feedRes.rows.filter((r) => r.item_type === 'comment').map((r) => r.item_id);

        const postsMap = new Map();
        if (postIds.length > 0) {
            const postsRes = await pool.query(
                `SELECT p.*, u.username, u.avatar_url,
                        c.name AS community_name, c.display_name AS community_display_name, c.banner_color AS community_banner_color,
                        COALESCE((SELECT SUM(vote_type)::int FROM votes WHERE post_id = p.id), 0) AS score,
                        COALESCE((SELECT COUNT(*)::int FROM comments WHERE post_id = p.id AND is_deleted = FALSE), 0) AS comment_count,
                        COALESCE((SELECT COUNT(*)::int FROM post_awards WHERE post_id = p.id), 0) AS award_count,
                        COALESCE((SELECT vote_type::int FROM votes WHERE post_id = p.id AND user_id = $2), 0) AS user_vote,
                        CASE WHEN $2::int IS NOT NULL AND EXISTS(SELECT 1 FROM saved_posts WHERE post_id = p.id AND user_id = $2) THEN TRUE ELSE FALSE END AS is_saved,
                        CASE WHEN $2::int IS NOT NULL AND EXISTS(SELECT 1 FROM post_follows WHERE post_id = p.id AND user_id = $2) THEN TRUE ELSE FALSE END AS is_following
                 FROM posts p
                 JOIN users u ON p.user_id = u.id
                 LEFT JOIN communities c ON p.community_id = c.id
                 WHERE p.id = ANY($1::int[])`,
                [postIds, currentUserId]
            );
            const enriched = await enrichPosts(pool, postsRes.rows, currentUserId);
            for (const p of enriched) postsMap.set(p.id, p);
        }

        const commentsMap = new Map();
        if (commentIds.length > 0) {
            const commRes = await pool.query(
                `SELECT c.id, c.post_id, c.parent_id, c.content, c.is_edited, c.created_at,
                        p.title AS post_title, p.content AS post_content, cm.name AS community_name,
                        COALESCE((SELECT SUM(vote_type)::int FROM comment_votes WHERE comment_id = c.id), 0) AS score
                 FROM comments c
                 JOIN posts p ON c.post_id = p.id
                 LEFT JOIN communities cm ON p.community_id = cm.id
                 WHERE c.id = ANY($1::int[])`,
                [commentIds]
            );
            for (const row of commRes.rows) {
                commentsMap.set(row.id, {
                    ...row,
                    post_slug: slugify(row.post_title),
                    post_snippet: stripHtml(row.post_content || '').slice(0, 100),
                    is_edited: Boolean(row.is_edited),
                    score: Number(row.score || 0)
                });
            }
        }

        const items = feedRes.rows
            .map((entry) => {
                if (entry.item_type === 'post' && postsMap.has(entry.item_id)) {
                    return { item_type: 'post', post: postsMap.get(entry.item_id) };
                }
                if (entry.item_type === 'comment' && commentsMap.has(entry.item_id)) {
                    return { item_type: 'comment', comment: commentsMap.get(entry.item_id) };
                }
                return null;
            })
            .filter(Boolean);

        res.json(items);
    } catch (err) {
        next(err);
    }
});

router.get('/profile/:username/posts', optionalAuth, validate({ query: paginationQuerySchema }), async (req, res, next) => {
    const { page, limit } = req.validated.query;
    const currentUserId = req.user ? req.user.id : null;

    try {
        const data = await fetchUserPostCollection({
            whereSql: 'u.username = $1 AND p.is_removed = FALSE',
            orderBySql: 'p.created_at DESC',
            filterParams: [req.params.username],
            currentUserId,
            page,
            limit
        });
        res.json(data.posts);
    } catch (err) {
        next(err);
    }
});

router.get('/profile/:username/comments', validate({ query: paginationQuerySchema }), async (req, res, next) => {
    const { page, limit } = req.validated.query;
    const offset = (page - 1) * limit;

    try {
        const result = await pool.query(
            `SELECT
                c.id,
                c.post_id,
                c.user_id,
                c.parent_id,
                c.content,
                c.is_edited,
                c.created_at,
                p.title AS post_title,
                p.content AS post_content,
                cm.name AS community_name,
                COALESCE((SELECT SUM(vote_type)::int FROM comment_votes WHERE comment_id = c.id), 0) AS score
             FROM comments c
             JOIN users u ON c.user_id = u.id
             JOIN posts p ON c.post_id = p.id
             LEFT JOIN communities cm ON p.community_id = cm.id
             WHERE u.username = $1 AND c.is_deleted = FALSE AND p.is_removed = FALSE
             ORDER BY c.created_at DESC
             LIMIT $2 OFFSET $3`,
            [req.params.username, limit, offset]
        );

        const comments = result.rows.map((row) => {
            const plainPost = stripHtml(row.post_content || '');
            return {
                id: row.id,
                post_id: row.post_id,
                parent_id: row.parent_id,
                content: row.content,
                is_edited: Boolean(row.is_edited),
                created_at: row.created_at,
                score: Number(row.score || 0),
                post_title: row.post_title || '',
                post_slug: slugify(row.post_title),
                community_name: row.community_name || null,
                post_snippet: plainPost.slice(0, 100)
            };
        });

        res.json(comments);
    } catch (err) {
        next(err);
    }
});

router.post('/profile/:username/follow', authenticateToken, async (req, res, next) => {
    try {
        const targetRes = await pool.query('SELECT id, username FROM users WHERE username = $1', [req.params.username]);
        const target = targetRes.rows[0];
        if (!target) return next(new AppError(404, 'Kullanıcı bulunamadı.'));
        if (target.id === req.user.id) return next(new AppError(400, 'Kendinizi takip edemezsiniz.'));

        const existing = await pool.query(
            'SELECT id FROM user_follows WHERE follower_id = $1 AND following_id = $2',
            [req.user.id, target.id]
        );

        let following;
        if (existing.rows.length > 0) {
            await pool.query('DELETE FROM user_follows WHERE id = $1', [existing.rows[0].id]);
            following = false;
        } else {
            await pool.query('INSERT INTO user_follows (follower_id, following_id) VALUES ($1, $2)', [req.user.id, target.id]);
            following = true;
            await createNotification(pool, req.app.get('io'), {
                userId: target.id,
                actorId: req.user.id,
                type: 'follow',
                message: `${req.user.username} seni takip etmeye başladı.`,
                url: `/u/${encodeURIComponent(req.user.username)}`
            });
        }

        const countRes = await pool.query('SELECT COUNT(*)::int AS follower_count FROM user_follows WHERE following_id = $1', [target.id]);
        res.json({ following, follower_count: countRes.rows[0].follower_count });
    } catch (err) {
        next(err);
    }
});

router.post('/profile/:username/block', authenticateToken, async (req, res, next) => {
    try {
        const targetRes = await pool.query('SELECT id, username FROM users WHERE username = $1', [req.params.username]);
        const target = targetRes.rows[0];
        if (!target) return next(new AppError(404, 'Kullanıcı bulunamadı.'));
        if (target.id === req.user.id) return next(new AppError(400, 'Kendinizi engelleyemezsiniz.'));

        const existing = await pool.query(
            'SELECT id FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2',
            [req.user.id, target.id]
        );

        let blocked;
        if (existing.rows.length > 0) {
            await pool.query('DELETE FROM user_blocks WHERE id = $1', [existing.rows[0].id]);
            blocked = false;
        } else {
            await pool.query('INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)', [req.user.id, target.id]);
            await pool.query(
                `DELETE FROM user_follows
                 WHERE (follower_id = $1 AND following_id = $2)
                    OR (follower_id = $2 AND following_id = $1)`,
                [req.user.id, target.id]
            );
            blocked = true;
        }

        res.json({ blocked });
    } catch (err) {
        next(err);
    }
});

router.get('/me/export', authenticateToken, async (req, res, next) => {
    const userId = req.user.id;
    try {
        const [userRes, postsRes, commentsRes, savedRes, commRes, awardsRes, invRes, feedsRes] = await Promise.all([
            pool.query(
                `SELECT id, username, email, email_verified, has_password, (google_id IS NOT NULL) AS google_linked,
                        onboarding_completed, bio, avatar_url, karma, post_karma, comment_karma, coins, notif_prefs, created_at
                 FROM users WHERE id = $1`,
                [userId]
            ),
            pool.query(
                `SELECT id, type, title, content, link_url, flair, community_id, is_nsfw, is_spoiler, is_oc, created_at
                 FROM posts WHERE user_id = $1 ORDER BY created_at DESC`,
                [userId]
            ),
            pool.query(
                `SELECT id, post_id, parent_id, content, is_edited, is_deleted, created_at
                 FROM comments WHERE user_id = $1 ORDER BY created_at DESC`,
                [userId]
            ),
            pool.query(
                `SELECT post_id, created_at FROM saved_posts WHERE user_id = $1 ORDER BY created_at DESC`,
                [userId]
            ),
            pool.query(
                `SELECT c.id, c.name, c.display_name, cm.role, cm.user_flair, cm.joined_at
                 FROM community_members cm
                 JOIN communities c ON c.id = cm.community_id
                 WHERE cm.user_id = $1 ORDER BY cm.joined_at DESC`,
                [userId]
            ),
            pool.query(
                `SELECT award_type, created_at FROM user_exclusive_awards WHERE user_id = $1 ORDER BY created_at ASC`,
                [userId]
            ),
            pool.query(
                `SELECT award_type, count::int AS count FROM user_inventory WHERE user_id = $1 AND count > 0`,
                [userId]
            ),
            pool.query(
                `SELECT id, name, slug, description, is_public, created_at FROM custom_feeds WHERE user_id = $1`,
                [userId]
            )
        ]);

        const profile = userRes.rows[0];
        if (!profile) return next(new AppError(404, 'Kullanıcı bulunamadı.'));

        const safeName = String(profile.username || 'user').replace(/[^a-zA-Z0-9_-]/g, '_');
        res.setHeader('Content-Disposition', `attachment; filename="needit-export-${safeName}.json"`);
        res.json({
            exported_at: new Date().toISOString(),
            profile,
            posts: postsRes.rows,
            comments: commentsRes.rows,
            saved_posts: savedRes.rows,
            communities: commRes.rows,
            exclusive_awards: awardsRes.rows,
            inventory: invRes.rows,
            custom_feeds: feedsRes.rows
        });
    } catch (err) {
        next(err);
    }
});

module.exports = router;
