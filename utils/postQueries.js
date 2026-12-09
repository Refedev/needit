const { parseMediaList } = require('./sanitize');
const { slugify } = require('./slug');

function formatBasePostRow(row) {
    let linkPreview = null;
    if (row.link_preview) {
        try {
            linkPreview = typeof row.link_preview === 'string' ? JSON.parse(row.link_preview) : row.link_preview;
        } catch {
            linkPreview = null;
        }
    }

    return {
        ...row,
        score: Number(row.score || 0),
        comment_count: Number(row.comment_count || 0),
        award_count: Number(row.award_count || 0),
        user_vote: row.user_vote !== null && row.user_vote !== undefined ? Number(row.user_vote) : 0,
        is_saved: Boolean(row.is_saved),
        is_following: Boolean(row.is_following),
        is_hidden: Boolean(row.is_hidden),
        is_edited: Boolean(row.is_edited),
        is_pinned: Boolean(row.is_pinned),
        is_locked: Boolean(row.is_locked),
        is_removed: Boolean(row.is_removed),
        is_nsfw: Boolean(row.is_nsfw),
        is_spoiler: Boolean(row.is_spoiler),
        is_oc: Boolean(row.is_oc),
        slug: slugify(row.title),
        media: parseMediaList(row.media_url, row.type),
        link_preview: linkPreview,
        poll: null,
        crosspost: null
    };
}

async function buildPollSummary(db, postId, pollEndsAt, userId) {
    const optRes = await db.query(
        `SELECT po.id, po.label, po.position, COUNT(pv.id)::int AS votes
         FROM poll_options po
         LEFT JOIN poll_votes pv ON pv.option_id = po.id
         WHERE po.post_id = $1
         GROUP BY po.id, po.label, po.position
         ORDER BY po.position ASC, po.id ASC`,
        [postId]
    );

    let userOptionId = null;
    if (userId) {
        const uvRes = await db.query(
            'SELECT option_id FROM poll_votes WHERE post_id = $1 AND user_id = $2',
            [postId, userId]
        );
        userOptionId = uvRes.rows[0]?.option_id || null;
    }

    const totalVotes = optRes.rows.reduce((sum, o) => sum + Number(o.votes || 0), 0);
    const isClosed = pollEndsAt ? new Date(pollEndsAt).getTime() <= Date.now() : false;

    return {
        ends_at: pollEndsAt,
        is_closed: isClosed,
        total_votes: totalVotes,
        user_option_id: userOptionId,
        options: optRes.rows.map((o) => ({
            id: o.id,
            label: o.label,
            votes: Number(o.votes || 0),
            percentage: totalVotes > 0 ? Math.round((Number(o.votes || 0) / totalVotes) * 100) : 0
        }))
    };
}

async function enrichPosts(db, rows, userId) {
    const posts = rows.map(formatBasePostRow);
    if (!posts.length) return posts;

    const pollPostIds = posts.filter((p) => p.type === 'poll').map((p) => p.id);
    if (pollPostIds.length > 0) {
        const optRes = await db.query(
            `SELECT po.id, po.post_id, po.label, po.position, COUNT(pv.id)::int AS votes
             FROM poll_options po
             LEFT JOIN poll_votes pv ON pv.option_id = po.id
             WHERE po.post_id = ANY($1::int[])
             GROUP BY po.id, po.post_id, po.label, po.position
             ORDER BY po.post_id ASC, po.position ASC, po.id ASC`,
            [pollPostIds]
        );

        const userVotesMap = new Map();
        if (userId) {
            const uvRes = await db.query(
                'SELECT post_id, option_id FROM poll_votes WHERE user_id = $1 AND post_id = ANY($2::int[])',
                [userId, pollPostIds]
            );
            for (const row of uvRes.rows) {
                userVotesMap.set(row.post_id, row.option_id);
            }
        }

        const optionsByPost = new Map();
        for (const opt of optRes.rows) {
            if (!optionsByPost.has(opt.post_id)) optionsByPost.set(opt.post_id, []);
            optionsByPost.get(opt.post_id).push(opt);
        }

        for (const post of posts) {
            if (post.type !== 'poll') continue;
            const opts = optionsByPost.get(post.id) || [];
            const totalVotes = opts.reduce((s, o) => s + Number(o.votes || 0), 0);
            const isClosed = post.poll_ends_at ? new Date(post.poll_ends_at).getTime() <= Date.now() : false;
            post.poll = {
                ends_at: post.poll_ends_at,
                is_closed: isClosed,
                total_votes: totalVotes,
                user_option_id: userVotesMap.get(post.id) || null,
                options: opts.map((o) => ({
                    id: o.id,
                    label: o.label,
                    votes: Number(o.votes || 0),
                    percentage: totalVotes > 0 ? Math.round((Number(o.votes || 0) / totalVotes) * 100) : 0
                }))
            };
        }
    }

    const crosspostIds = [...new Set(posts.map((p) => p.crosspost_of).filter(Boolean))];
    if (crosspostIds.length > 0) {
        const cpRes = await db.query(
            `SELECT p.id, p.title, p.type, p.content, p.media_url, p.link_url, p.flair,
                    p.is_nsfw, p.is_spoiler, p.is_oc, p.is_removed, p.created_at,
                    u.username, c.name AS community_name, c.banner_color AS community_banner_color,
                    COALESCE((SELECT SUM(vote_type)::int FROM votes WHERE post_id = p.id), 0) AS score,
                    COALESCE((SELECT COUNT(*)::int FROM comments WHERE post_id = p.id AND is_deleted = FALSE), 0) AS comment_count
             FROM posts p
             JOIN users u ON p.user_id = u.id
             LEFT JOIN communities c ON p.community_id = c.id
             WHERE p.id = ANY($1::int[])`,
            [crosspostIds]
        );

        const cpMap = new Map();
        for (const row of cpRes.rows) {
            cpMap.set(row.id, {
                id: row.id,
                title: row.is_removed ? '[Kaldırıldı]' : row.title,
                slug: slugify(row.title),
                type: row.type,
                content: row.is_removed ? '' : row.content,
                media: row.is_removed ? [] : parseMediaList(row.media_url, row.type),
                link_url: row.is_removed ? null : row.link_url,
                flair: row.flair,
                is_nsfw: Boolean(row.is_nsfw),
                is_spoiler: Boolean(row.is_spoiler),
                is_oc: Boolean(row.is_oc),
                is_removed: Boolean(row.is_removed),
                created_at: row.created_at,
                username: row.username,
                community_name: row.community_name,
                community_banner_color: row.community_banner_color,
                score: Number(row.score || 0),
                comment_count: Number(row.comment_count || 0)
            });
        }

        for (const post of posts) {
            if (post.crosspost_of && cpMap.has(post.crosspost_of)) {
                post.crosspost = cpMap.get(post.crosspost_of);
            }
        }
    }

    return posts;
}

module.exports = {
    formatBasePostRow,
    buildPollSummary,
    enrichPosts
};
