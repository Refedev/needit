const webpush = require('web-push');
const { NODE_ENV, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = require('../config/env');
const { logger } = require('./logger');

let vapidInitialized = false;
const testPushOutbox = [];

function isPushConfigured() {
    return Boolean(VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY);
}

function getVapidPublicKey() {
    return VAPID_PUBLIC_KEY || null;
}

function getTestPushOutbox() {
    return testPushOutbox;
}

function clearTestPushOutbox() {
    testPushOutbox.length = 0;
}

function ensureVapidConfigured() {
    if (vapidInitialized) return true;
    if (!isPushConfigured()) return false;
    try {
        webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
        vapidInitialized = true;
        return true;
    } catch (err) {
        logger.warn('webpush_vapid_init_failed', { error: err.message });
        return false;
    }
}

async function sendPushToUser(dbClient, userId, payload) {
    if (!userId || !payload) {
        return { sent: 0, total: 0, configured: isPushConfigured() };
    }

    const normalizedPayload = {
        title: String(payload.title || 'Needit').slice(0, 120),
        body: String(payload.body || '').slice(0, 240),
        url: payload.url || '/',
        tag: payload.tag || 'needit-notification',
        icon: payload.icon || '/icons/icon-192.png',
        badge: payload.badge || '/icons/badge-72.png',
        type: payload.type || 'notification',
        data: payload.data || {}
    };

    let subs = [];
    try {
        const res = await dbClient.query(
            'SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1',
            [userId]
        );
        subs = res.rows || [];
    } catch (err) {
        logger.warn('webpush_fetch_subs_failed', { userId, error: err.message });
        return { sent: 0, total: 0, configured: isPushConfigured() };
    }

    if (NODE_ENV === 'test') {
        if (subs.length > 0) {
            testPushOutbox.push({
                userId,
                subscriptions: subs.map((s) => s.endpoint),
                payload: normalizedPayload,
                createdAt: new Date().toISOString()
            });
        }
        return { sent: subs.length, total: subs.length, configured: true, mode: 'test' };
    }

    if (!ensureVapidConfigured()) {
        return { sent: 0, total: subs.length, configured: false };
    }

    if (subs.length === 0) {
        return { sent: 0, total: 0, configured: true };
    }

    const bodyJson = JSON.stringify(normalizedPayload);
    let sent = 0;
    const expiredIds = [];
    const succeededIds = [];

    await Promise.all(
        subs.map(async (sub) => {
            try {
                await webpush.sendNotification(
                    {
                        endpoint: sub.endpoint,
                        keys: {
                            p256dh: sub.p256dh,
                            auth: sub.auth
                        }
                    },
                    bodyJson,
                    { TTL: 60 * 60 * 24 }
                );
                sent += 1;
                succeededIds.push(sub.id);
            } catch (err) {
                const status = err?.statusCode;
                if (status === 404 || status === 410 || status === 403) {
                    expiredIds.push(sub.id);
                } else {
                    logger.warn('webpush_send_failed', {
                        userId,
                        subscriptionId: sub.id,
                        statusCode: status || null,
                        error: err?.message || 'unknown'
                    });
                }
            }
        })
    );

    if (expiredIds.length > 0) {
        try {
            await dbClient.query('DELETE FROM push_subscriptions WHERE id = ANY($1::int[])', [expiredIds]);
        } catch (err) {
            logger.warn('webpush_cleanup_failed', { error: err.message });
        }
    }

    if (succeededIds.length > 0) {
        try {
            await dbClient.query(
                'UPDATE push_subscriptions SET last_used_at = NOW() WHERE id = ANY($1::int[])',
                [succeededIds]
            );
        } catch {
            // ignore non-critical timestamp update error
        }
    }

    return { sent, total: subs.length, configured: true };
}

module.exports = {
    isPushConfigured,
    getVapidPublicKey,
    getTestPushOutbox,
    clearTestPushOutbox,
    sendPushToUser
};
