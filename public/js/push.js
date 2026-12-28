import { apiFetch, getToken } from './api.js';

const DESKTOP_NOTIF_KEY = 'needit_desktop_notif_enabled';
let cachedHasPushSubscription = false;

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

export function isBraveBrowser() {
    return typeof navigator !== 'undefined' && Boolean(navigator.brave);
}

export function isDesktopNotificationSupported() {
    return typeof window !== 'undefined' && 'Notification' in window;
}

export function isPushSupported() {
    return (
        typeof window !== 'undefined' &&
        'serviceWorker' in navigator &&
        'PushManager' in window &&
        'Notification' in window
    );
}

export function isDesktopNotifEnabled() {
    try {
        return localStorage.getItem(DESKTOP_NOTIF_KEY) === '1';
    } catch {
        return false;
    }
}

export function setDesktopNotifEnabled(enabled) {
    try {
        if (enabled) localStorage.setItem(DESKTOP_NOTIF_KEY, '1');
        else localStorage.removeItem(DESKTOP_NOTIF_KEY);
    } catch {
        // ignore storage errors
    }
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
            try {
                return (await navigator.serviceWorker.ready) || existing;
            } catch {
                return existing;
            }
        }
        const reg = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
        try {
            return (await navigator.serviceWorker.ready) || reg;
        } catch {
            return reg;
        }
    } catch {
        return null;
    }
}

export async function showBrowserNotification({
    title = 'Needit',
    body = '',
    url = '/',
    tag = 'needit-notification',
    type = 'notification',
    data = {}
} = {}) {
    if (!isDesktopNotificationSupported() || Notification.permission !== 'granted') {
        return false;
    }

    const options = {
        body: String(body || 'Yeni bir bildiriminiz var.'),
        icon: '/icons/icon-192.png',
        badge: '/icons/badge-72.png',
        tag,
        renotify: true,
        data: {
            url: url || '/',
            type,
            ...data
        }
    };

    try {
        const reg = await getSwRegistration();
        if (reg && typeof reg.showNotification === 'function') {
            await reg.showNotification(title, options);
            return true;
        }
    } catch {
        // fall through to window.Notification
    }

    try {
        const n = new Notification(title, options);
        n.onclick = () => {
            window.focus();
            if (url) window.location.href = url;
            n.close();
        };
        return true;
    } catch {
        return false;
    }
}

export async function notifyDesktopIfFallback(payload) {
    if (
        !isDesktopNotificationSupported() ||
        Notification.permission !== 'granted' ||
        !isDesktopNotifEnabled() ||
        cachedHasPushSubscription
    ) {
        return false;
    }
    return showBrowserNotification(payload);
}

export async function getPushState() {
    const supported = isPushSupported();
    const desktopSupported = isDesktopNotificationSupported();
    const iosNeedsInstall = isIosNeedsInstall();
    const isBrave = isBraveBrowser();
    const desktopEnabled = isDesktopNotifEnabled();

    let serverEnabled = false;
    let publicKey = null;
    try {
        const cfg = await apiFetch('/notifications/push/vapid-key', { auth: false });
        serverEnabled = Boolean(cfg?.enabled && cfg?.publicKey);
        publicKey = cfg?.publicKey || null;
    } catch {
        // ignore network error
    }

    if (!desktopSupported) {
        cachedHasPushSubscription = false;
        return {
            supported: false,
            desktopSupported: false,
            iosNeedsInstall,
            isBrave,
            serverEnabled,
            publicKey,
            permission: 'unsupported',
            subscribed: false,
            desktopEnabled: false,
            mode: 'off',
            endpoint: null
        };
    }

    const permission = Notification.permission;
    let subscribed = false;
    let endpoint = null;

    if (supported) {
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
    }

    cachedHasPushSubscription = Boolean(subscribed && permission === 'granted');
    const mode = subscribed && permission === 'granted'
        ? 'push'
        : (desktopEnabled && permission === 'granted' ? 'desktop' : 'off');

    return {
        supported,
        desktopSupported: true,
        iosNeedsInstall,
        isBrave,
        serverEnabled,
        publicKey,
        permission,
        subscribed,
        desktopEnabled,
        mode,
        endpoint
    };
}

export async function subscribeToPush() {
    if (!isDesktopNotificationSupported()) {
        if (isIosNeedsInstall()) {
            throw new Error('iOS cihazlarda anlık bildirimler için önce Paylaş → Ana Ekrana Ekle ile uygulamayı kurmalısınız.');
        }
        throw new Error('Bu tarayıcı masaüstü veya anlık bildirimleri desteklemiyor.');
    }
    if (!getToken()) {
        throw new Error('Bildirimleri açmak için giriş yapmalısınız.');
    }

    let permission = Notification.permission;
    if (permission === 'default') {
        permission = await Notification.requestPermission();
    }
    if (permission !== 'granted') {
        throw new Error('Bildirim izni verilmedi. Tarayıcı site ayarlarından izin verebilirsiniz.');
    }

    let cfg = null;
    try {
        cfg = await apiFetch('/notifications/push/vapid-key', { auth: false });
    } catch {
        cfg = null;
    }

    const isBrave = isBraveBrowser();
    if (isPushSupported() && cfg?.enabled && cfg?.publicKey) {
        try {
            const reg = await getSwRegistration();
            if (reg?.pushManager) {
                let sub = await reg.pushManager.getSubscription();
                if (!sub) {
                    sub = await reg.pushManager.subscribe({
                        userVisibleOnly: true,
                        applicationServerKey: urlBase64ToUint8Array(cfg.publicKey)
                    });
                }
                const json = sub?.toJSON();
                if (json?.endpoint && json?.keys?.p256dh && json?.keys?.auth) {
                    await apiFetch('/notifications/push/subscribe', {
                        method: 'POST',
                        body: {
                            endpoint: json.endpoint,
                            keys: { p256dh: json.keys.p256dh, auth: json.keys.auth }
                        }
                    });
                    setDesktopNotifEnabled(true);
                    cachedHasPushSubscription = true;
                    return { subscribed: true, mode: 'push', endpoint: json.endpoint, isBrave };
                }
            }
        } catch {
            // Brave blocks Google FCM push registration by default -> fall back cleanly to Desktop Notifications
            setDesktopNotifEnabled(true);
            cachedHasPushSubscription = false;
            return { subscribed: true, mode: 'desktop', pushServiceBlocked: true, isBrave };
        }
    }

    setDesktopNotifEnabled(true);
    cachedHasPushSubscription = false;
    return { subscribed: true, mode: 'desktop', pushServiceBlocked: false, isBrave };
}

export async function unsubscribeFromPush({ silent = false } = {}) {
    setDesktopNotifEnabled(false);
    cachedHasPushSubscription = false;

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
        cachedHasPushSubscription = false;
        return false;
    }
    try {
        const reg = await getSwRegistration();
        const sub = await reg?.pushManager?.getSubscription();
        if (!sub) {
            cachedHasPushSubscription = false;
            return false;
        }
        const json = sub.toJSON();
        if (!json?.endpoint || !json?.keys?.p256dh || !json?.keys?.auth) {
            cachedHasPushSubscription = false;
            return false;
        }
        await apiFetch('/notifications/push/subscribe', {
            method: 'POST',
            body: {
                endpoint: json.endpoint,
                keys: { p256dh: json.keys.p256dh, auth: json.keys.auth }
            }
        });
        cachedHasPushSubscription = true;
        return true;
    } catch {
        cachedHasPushSubscription = false;
        return false;
    }
}

export async function sendTestPush() {
    return apiFetch('/notifications/push/test', { method: 'POST', body: {} });
}
