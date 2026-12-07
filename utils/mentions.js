const { createNotification } = require('./notifications');

function extractMentionedUsernames(text) {
    if (!text || typeof text !== 'string') return [];
    const strippedCode = text
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/`[^`]*`/g, ' ');

    const matches = strippedCode.matchAll(/(?<![\w/])u\/([a-zA-Z0-9_]{3,24})\b/g);
    const seen = new Set();
    const result = [];
    for (const m of matches) {
        const name = m[1];
        const lower = name.toLowerCase();
        if (!seen.has(lower)) {
            seen.add(lower);
            result.push(name);
            if (result.length >= 5) break;
        }
    }
    return result;
}

async function notifyMentions(dbClient, io, { text, actorId, actorUsername, postId, commentId = null, excludeUserIds = [] }) {
    const usernames = extractMentionedUsernames(text);
    if (!usernames.length) return;

    const excludeSet = new Set([actorId, ...excludeUserIds].filter(Boolean));
    const res = await dbClient.query(
        `SELECT u.id, u.username
         FROM users u
         WHERE LOWER(u.username) = ANY($1::text[])
           AND NOT EXISTS (
               SELECT 1 FROM user_blocks b
               WHERE b.blocker_id = u.id AND b.blocked_id = $2
           )`,
        [usernames.map((u) => u.toLowerCase()), actorId]
    );

    for (const row of res.rows) {
        if (excludeSet.has(row.id)) continue;
        excludeSet.add(row.id);
        await createNotification(dbClient, io, {
            userId: row.id,
            actorId,
            type: 'mention',
            postId,
            commentId,
            message: `${actorUsername} bir ${commentId ? 'yorumda' : 'gönderide'} senden bahsetti.`
        });
    }
}

module.exports = {
    extractMentionedUsernames,
    notifyMentions
};
