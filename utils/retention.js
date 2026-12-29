const { createNotification } = require('./notifications');

const UPVOTE_MILESTONES = [5, 10, 25, 50, 100, 250, 500];
const STREAK_MILESTONES = [3, 7, 14, 30, 100];

function toUtcDateString(date = new Date()) {
    return new Date(date).toISOString().slice(0, 10);
}

function getYesterdayUtcString(date = new Date()) {
    const d = new Date(date);
    d.setUTCDate(d.getUTCDate() - 1);
    return toUtcDateString(d);
}

function normalizeDbDate(val) {
    if (!val) return null;
    if (typeof val === 'string') {
        const m = val.match(/^(\d{4}-\d{2}-\d{2})/);
        return m ? m[1] : null;
    }
    if (val instanceof Date && !Number.isNaN(val.getTime())) {
        return val.toISOString().slice(0, 10);
    }
    return null;
}

function computeEffectiveStreak(row, now = new Date()) {
    const today = toUtcDateString(now);
    const yesterday = getYesterdayUtcString(now);
    const last = normalizeDbDate(row?.streak_last_active_date ?? row?.last_date);
    const activeToday = last === today;
    const isAlive = activeToday || last === yesterday;
    const current = isAlive ? Math.max(Number(row?.streak_current || 0), 0) : 0;
    const longest = Math.max(Number(row?.streak_longest || 0), 0);

    return {
        current,
        longest,
        active_today: activeToday,
        last_active_date: last
    };
}

async function recordDailyStreak(pool, userId, { io = null, now = new Date() } = {}) {
    if (!userId) return null;

    const today = toUtcDateString(now);
    const yesterday = getYesterdayUtcString(now);
    let result = null;
    let milestoneHit = null;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const res = await client.query(
            `SELECT streak_current, streak_longest, TO_CHAR(streak_last_active_date, 'YYYY-MM-DD') AS last_date
             FROM users
             WHERE id = $1
             FOR UPDATE`,
            [userId]
        );
        const row = res.rows[0];
        if (!row) {
            await client.query('ROLLBACK');
            return null;
        }

        if (row.last_date === today) {
            await client.query('ROLLBACK');
            return {
                current: Math.max(Number(row.streak_current || 0), 0),
                longest: Math.max(Number(row.streak_longest || 0), 0),
                active_today: true,
                last_active_date: today,
                updated: false,
                milestoneHit: null
            };
        }

        const nextCurrent = row.last_date === yesterday
            ? Math.max(Number(row.streak_current || 0), 0) + 1
            : 1;
        const nextLongest = Math.max(Number(row.streak_longest || 0), nextCurrent);

        await client.query(
            `UPDATE users
             SET streak_current = $1,
                 streak_longest = $2,
                 streak_last_active_date = $3::date
             WHERE id = $4`,
            [nextCurrent, nextLongest, today, userId]
        );

        await client.query('COMMIT');
        milestoneHit = STREAK_MILESTONES.includes(nextCurrent) ? nextCurrent : null;
        result = {
            current: nextCurrent,
            longest: nextLongest,
            active_today: true,
            last_active_date: today,
            updated: true,
            milestoneHit
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }

    if (milestoneHit) {
        try {
            await createNotification(pool, io, {
                userId,
                actorId: null,
                type: 'streak',
                message: `Tebrikler! ${milestoneHit} günlük Needit serisine ulaştın!`,
                url: '/profile'
            });
        } catch (err) {
            console.warn('[retention] Failed to send streak notification:', err.message);
        }
    }

    return result;
}

async function safeRecordDailyStreak(pool, userId, opts = {}) {
    try {
        return await recordDailyStreak(pool, userId, opts);
    } catch (err) {
        console.warn('[retention] Streak update failed:', err.message);
        return null;
    }
}

async function checkAndNotifyVoteMilestone(pool, io, {
    targetType,
    targetId,
    ownerId,
    actorId,
    score,
    postId,
    title = ''
}) {
    if (!ownerId || ownerId === actorId || !Number.isInteger(score) || score < UPVOTE_MILESTONES[0]) {
        return null;
    }

    try {
        const eligible = UPVOTE_MILESTONES.filter((t) => score >= t);
        const inserted = [];
        for (const threshold of eligible) {
            const insRes = await pool.query(
                `INSERT INTO vote_milestones (target_type, target_id, threshold)
                 VALUES ($1, $2, $3)
                 ON CONFLICT (target_type, target_id, threshold) DO NOTHING
                 RETURNING threshold`,
                [targetType, targetId, threshold]
            );
            if (insRes.rows[0]) {
                inserted.push(Number(insRes.rows[0].threshold));
            }
        }

        if (!inserted.length) return null;
        const highest = Math.max(...inserted);

        if (targetType === 'post') {
            const cleanTitle = String(title || '').trim();
            const shortTitle = cleanTitle.length > 60 ? `${cleanTitle.slice(0, 57)}...` : cleanTitle;
            const message = shortTitle
                ? `Gönderin ${highest} puana ulaştı: "${shortTitle}"`
                : `Gönderin ${highest} puana ulaştı!`;

            await createNotification(pool, io, {
                userId: ownerId,
                actorId,
                type: 'upvote',
                postId: targetId,
                message
            });
        } else if (targetType === 'comment') {
            await createNotification(pool, io, {
                userId: ownerId,
                actorId,
                type: 'upvote',
                postId,
                commentId: targetId,
                message: `Yorumun ${highest} puana ulaştı!`
            });
        }

        return highest;
    } catch (err) {
        console.warn('[retention] Vote milestone notification failed:', err.message);
        return null;
    }
}

module.exports = {
    UPVOTE_MILESTONES,
    STREAK_MILESTONES,
    toUtcDateString,
    getYesterdayUtcString,
    normalizeDbDate,
    computeEffectiveStreak,
    recordDailyStreak,
    safeRecordDailyStreak,
    checkAndNotifyVoteMilestone
};
