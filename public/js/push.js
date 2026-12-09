import { apiFetch, getToken } from './api.js';

function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; i += 1) {
        outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
}

export function isPushSupported() {
    return (
        typeof window !== 'undefined' &&
        'serviceWorker' in navigator &&
        'PushManager' in window &&
        'Notification' in window
    );
}

export function isIosDevice() {
    if (typeof navigator === 'undefined') return false;
    return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export function isStandalonePwa() {
    if (typeof window === 'undefined') return false;
    return Boolean(
        window.matchMedia?.('(display-mode: standalone)').matches ||
        window.navigator?.standalone === true
    );
}

export function isIosNeedsInstall() {
    return isIosDevice() && !isStandalonePwa();
}

async function getSwRegistration() {
    if (!('serviceWorker' in navigator)) return null;
    try {
        const existing = await navigator.serviceWorker.getRegistration('/');
        if (existing) {
            await navigator.serviceWorker.ready;
            return existing;
        }
        const reg = await navigator.serviceWorker.register('/sw.js');
        await navigator.serviceWorker.ready;
        return reg;
    } catch {
        return null;
    }
}

export async function getPushState() {
    const supported = isPushSupported();
    const iosNeedsInstall = isIosNeedsInstall();

    let serverEnabled = false;
    let publicKey = null;
    try {
        const cfg = await apiFetch('/notifications/push/vapid-key', { auth: false });
        serverEnabled = Boolean(cfg?.enabled && cfg?.publicKey);
        publicKey = cfg?.publicKey || null;
    } catch {
        // ignore network error
    }

    if (!supported) {
        return {
            supported: false,
            iosNeedsInstall,
            serverEnabled,
            publicKey,
            permission: 'unsupported',
            subscribed: false,
            endpoint: null
        };
    }

    const permission = Notification.permission;
    let subscribed = false;
    let endpoint = null;

    try {
        const reg = await getSwRegistration();
        const sub = await reg?.pushManager?.getSubscription();
        if (sub) {
            subscribed = true;
            endpoint = sub.endpoint;
        }
    } catch {
        // ignore
    }

    return { supported: true, iosNeedsInstall, serverEnabled, publicKey, permission, subscribed, endpoint };
}


export async function subscribeToPush() {
    if (!isPushSupported()) {
        if (isIosNeedsInstall()) {
            throw new Error('iOS cihazlarda anlık bildirimler için önce Paylaş → Ana Ekrana Ekle ile uygulamayı kurmalısınız.');
        }
        throw new Error('Bu tarayıcı anlık (push) bildirimlerini desteklemiyor.');
    }
    if (!getToken()) {
        throw new Error('Bildirimleri açmak için giriş yapmalısınız.');
    }

    const cfg = await apiFetch('/notifications/push/vapid-key', { auth: false });
    if (!cfg?.enabled || !cfg?.publicKey) {
        throw new Error('Sunucuda Web Push (VAPID) anahtarları henüz yapılandırılmamış.');
    }

    let permission = Notification.permission;
    if (permission === 'default') {
        permission = await Notification.requestPermission();
    }
    if (permission !== 'granted') {
        throw new Error('Bildirim izni verilmedi. Tarayıcı site ayarlarından izin verebilirsiniz.');
    }

    const reg = await getSwRegistration();
    if (!reg?.pushManager) {
        throw new Error('Service Worker hazırlanamadı. Sayfayı yenileyip tekrar deneyin.');
    }

    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
        sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(cfg.publicKey)
        });
    }

    const json = sub.toJSON();
    if (!json?.endpoint || !json?.keys?.p256dh || !json?.keys?.auth) {
        throw new Error('Tarayıcı push aboneliği anahtarları alınamadı.');
    }

    await apiFetch('/notifications/push/subscribe', {
        method: 'POST',
        body: {
            endpoint: json.endpoint,
            keys: { p256dh: json.keys.p256dh, auth: json.keys.auth }
        }
    });

    return { subscribed: true, endpoint: json.endpoint };
}

export async function unsubscribeFromPush({ silent = false } = {}) {
    if (!isPushSupported()) return { subscribed: false };

    let endpoint = null;
    try {
        const reg = await navigator.serviceWorker.getRegistration('/');
        const sub = await reg?.pushManager?.getSubscription();
        if (sub) {
            endpoint = sub.endpoint;
            if (getToken()) {
                await apiFetch('/notifications/push/unsubscribe', {
                    method: 'POST',
                    body: { endpoint }
                }).catch(() => {});
            }
            await sub.unsubscribe().catch(() => {});
        } else if (getToken() && !silent) {
            await apiFetch('/notifications/push/unsubscribe', {
                method: 'POST',
                body: {}
            }).catch(() => {});
        }
    } catch (err) {
        if (!silent) throw err;
    }

    return { subscribed: false, endpoint };
}

export async function syncPushSubscriptionIfGranted() {
    if (!getToken() || !isPushSupported() || Notification.permission !== 'granted') {
        return false;
    }
    try {
        const reg = await getSwRegistration();
        const sub = await reg?.pushManager?.getSubscription();
        if (!sub) return false;
        const json = sub.toJSON();
        if (!json?.endpoint || !json?.keys?.p256dh || !json?.keys?.auth) return false;
        await apiFetch('/notifications/push/subscribe', {
            method: 'POST',
            body: {
                endpoint: json.endpoint,
                keys: { p256dh: json.keys.p256dh, auth: json.keys.auth }
            }
        });
        return true;
    } catch {
        return false;
    }
}

export async function sendTestPush() {
    return apiFetch('/notifications/push/test', { method: 'POST', body: {} });
}
