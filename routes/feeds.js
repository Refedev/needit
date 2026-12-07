const express = require('express');
const { z } = require('zod');
const { pool } = require('../db/database');
const { authenticateToken, optionalAuth } = require('../middleware/auth');
const { validate, idParamSchema } = require('../middleware/validate');
const { slugify } = require('../utils/slug');
const AppError = require('../utils/AppError');

const router = express.Router();

const createFeedSchema = z.object({
    name: z.string().trim().min(2, 'Akış adı en az 2 karakter olmalıdır.').max(60),
    description: z.string().trim().max(300).optional().default(''),
    is_public: z.boolean().optional().default(true),
    community_ids: z.array(z.coerce.number().int().positive()).max(30).optional().default([])
});

const updateFeedSchema = z.object({
    name: z.string().trim().min(2).max(60).optional(),
    description: z.string().trim().max(300).optional(),
    is_public: z.boolean().optional(),
    community_ids: z.array(z.coerce.number().int().positive()).max(30).optional()
});

async function hydrateFeeds(db, feedRows) {
    if (!feedRows.length) return [];
    const feedIds = feedRows.map((f) => f.id);
    const commRes = await db.query(
        `SELECT cfc.feed_id, c.id, c.name, c.display_name, c.banner_color
         FROM custom_feed_communities cfc
         JOIN communities c ON c.id = cfc.community_id
         WHERE cfc.feed_id = ANY($1::int[])
         ORDER BY c.display_name ASC`,
        [feedIds]
    );
    const byFeed = new Map();
    for (const row of commRes.rows) {
        if (!byFeed.has(row.feed_id)) byFeed.set(row.feed_id, []);
        byFeed.get(row.feed_id).push({
            id: row.id,
            name: row.name,
            display_name: row.display_name,
            banner_color: row.banner_color
        });
    }
    return feedRows.map((f) => ({
        ...f,
        communities: byFeed.get(f.id) || []
    }));
}

router.get('/', authenticateToken, async (req, res, next) => {
    try {
        const result = await pool.query(
            `SELECT id, user_id, name, slug, description, is_public, created_at
             FROM custom_feeds
             WHERE user_id = $1
             ORDER BY created_at DESC`,
            [req.user.id]
        );
        const feeds = await hydrateFeeds(pool, result.rows);
        res.json(feeds);
    } catch (err) {
        next(err);
    }
});

router.get('/:id', optionalAuth, validate({ params: idParamSchema }), async (req, res, next) => {
    const feedId = req.validated.params.id;
    const userId = req.user ? req.user.id : null;
    try {
        const result = await pool.query(
            `SELECT cf.id, cf.user_id, cf.name, cf.slug, cf.description, cf.is_public, cf.created_at,
                    u.username AS owner_username
             FROM custom_feeds cf
             JOIN users u ON u.id = cf.user_id
             WHERE cf.id = $1`,
            [feedId]
        );
        const feed = result.rows[0];
        if (!feed || (!feed.is_public && feed.user_id !== userId)) {
            return next(new AppError(404, 'Özel akış bulunamadı.'));
        }
        const [hydrated] = await hydrateFeeds(pool, [feed]);
        res.json(hydrated);
    } catch (err) {
        next(err);
    }
});

router.post('/', authenticateToken, validate({ body: createFeedSchema }), async (req, res, next) => {
    const { name, description, is_public, community_ids } = req.validated.body;
    const userId = req.user.id;
    const baseSlug = slugify(name).slice(0, 60) || 'akis';

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        let slug = baseSlug;
        const dupCheck = await client.query(
            'SELECT 1 FROM custom_feeds WHERE user_id = $1 AND slug = $2',
            [userId, slug]
        );
        if (dupCheck.rows.length > 0) {
            slug = `${baseSlug}-${Date.now().toString(36).slice(-4)}`;
        }

        const insRes = await client.query(
            `INSERT INTO custom_feeds (user_id, name, slug, description, is_public)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING id, user_id, name, slug, description, is_public, created_at`,
            [userId, name, slug, description, is_public]
        );
        const feed = insRes.rows[0];

        const uniqueIds = [...new Set(community_ids)];
        if (uniqueIds.length > 0) {
            const validComms = await client.query(
                'SELECT id FROM communities WHERE id = ANY($1::int[])',
                [uniqueIds]
            );
            for (const row of validComms.rows) {
                await client.query(
                    'INSERT INTO custom_feed_communities (feed_id, community_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
                    [feed.id, row.id]
                );
            }
        }

        await client.query('COMMIT');
        const [hydrated] = await hydrateFeeds(client, [feed]);
        res.status(201).json(hydrated);
    } catch (err) {
        await client.query('ROLLBACK');
        next(err);
    } finally {
        client.release();
    }
});

router.put('/:id', authenticateToken, validate({ params: idParamSchema, body: updateFeedSchema }), async (req, res, next) => {
    const feedId = req.validated.params.id;
    const { name, description, is_public, community_ids } = req.validated.body;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const curRes = await client.query('SELECT * FROM custom_feeds WHERE id = $1', [feedId]);
        const feed = curRes.rows[0];
        if (!feed) {
            await client.query('ROLLBACK');
            return next(new AppError(404, 'Özel akış bulunamadı.'));
        }
        if (feed.user_id !== req.user.id) {
            await client.query('ROLLBACK');
            return next(new AppError(403, 'Bu özel akışı düzenleme yetkiniz yok.'));
        }

        const nextName = name !== undefined ? name : feed.name;
        const nextDesc = description !== undefined ? description : feed.description;
        const nextPub = is_public !== undefined ? is_public : feed.is_public;
        await client.query(
            `UPDATE custom_feeds SET name = $1, description = $2, is_public = $3 WHERE id = $4`,
            [nextName, nextDesc, nextPub, feedId]
        );

        if (community_ids !== undefined) {
            await client.query('DELETE FROM custom_feed_communities WHERE feed_id = $1', [feedId]);
            const uniqueIds = [...new Set(community_ids)];
            if (uniqueIds.length > 0) {
                const validComms = await client.query(
                    'SELECT id FROM communities WHERE id = ANY($1::int[])',
                    [uniqueIds]
                );
                for (const row of validComms.rows) {
                    await client.query(
                        'INSERT INTO custom_feed_communities (feed_id, community_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
                        [feedId, row.id]
                    );
                }
            }
        }

        await client.query('COMMIT');
        const updated = await client.query('SELECT * FROM custom_feeds WHERE id = $1', [feedId]);
        const [hydrated] = await hydrateFeeds(client, updated.rows);
        res.json(hydrated);
    } catch (err) {
        await client.query('ROLLBACK');
        next(err);
    } finally {
        client.release();
    }
});

router.delete('/:id', authenticateToken, validate({ params: idParamSchema }), async (req, res, next) => {
    const feedId = req.validated.params.id;
    try {
        const curRes = await pool.query('SELECT user_id FROM custom_feeds WHERE id = $1', [feedId]);
        if (!curRes.rows[0]) return next(new AppError(404, 'Özel akış bulunamadı.'));
        if (curRes.rows[0].user_id !== req.user.id) {
            return next(new AppError(403, 'Bu özel akışı silme yetkiniz yok.'));
        }
        await pool.query('DELETE FROM custom_feeds WHERE id = $1', [feedId]);
        res.json({ deleted: true });
    } catch (err) {
        next(err);
    }
});

module.exports = router;
