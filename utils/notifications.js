const { emitToUser } = require('../socket');

async function createNotification(dbClient, io, { userId, actorId, type, postId = null, commentId = null, message }) {
    if (!userId || userId === actorId) return null;

    try {
        const prefRes = await dbClient.query('SELECT notif_prefs FROM users WHERE id = $1', [userId]);
        const rawPrefs = prefRes.rows[0]?.notif_prefs;
        if (rawPrefs) {
            const parsed = JSON.parse(rawPrefs);
            if (parsed && typeof parsed === 'object' && parsed[type] === false) {
                return null;
            }
        }
    } catch {
        // ignore invalid notif_prefs JSON and deliver normally
    }

    const result = await dbClient.query(
        `INSERT INTO notifications (user_id, actor_id, type, post_id, comment_id, message)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, user_id, actor_id, type, post_id, comment_id, message, is_read, created_at`,
        [userId, actorId, type, postId, commentId, message]
    );

    const notification = result.rows[0];
    if (notification && io) {
        emitToUser(io, userId, 'notification', notification);
    }
    return notification;
}

module.exports = {
    createNotification
};
