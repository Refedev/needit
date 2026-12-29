const { emitToUser } = require('../socket');
const { sendPushToUser } = require('./webPush');

function getPushTitleForType(type) {
    switch (type) {
        case 'comment':
            return 'Needit — Yeni Yorum';
        case 'reply':
            return 'Needit — Yorumuna Yanıt';
        case 'mention':
            return 'Needit — Senden Bahsedildi';
        case 'award':
            return 'Needit — Yeni Ödül';
        case 'follow':
            return 'Needit — Yeni Takipçi';
        case 'upvote':
            return 'Needit — Yeni Beğeni';
        case 'streak':
            return 'Needit — Günlük Seri';
        default:
            return 'Needit Bildirimi';
    }
}

function buildNotificationUrl({ postId, commentId, url }) {
    if (url) return url;
    if (postId && commentId) return `/comments/${postId}#comment-${commentId}`;
    if (postId) return `/comments/${postId}`;
    return '/';
}

async function createNotification(dbClient, io, { userId, actorId, type, postId = null, commentId = null, message, url = null }) {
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

    if (notification) {
        await sendPushToUser(dbClient, userId, {
            title: getPushTitleForType(type),
            body: message,
            url: buildNotificationUrl({ postId, commentId, url }),
            tag: `notif-${type}-${postId || notification.id}`,
            type,
            data: {
                notificationId: notification.id,
                postId,
                commentId
            }
        });
    }

    return notification;
}

module.exports = {
    createNotification
};
