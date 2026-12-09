const CACHE_NAME = 'needit-shell-v4';
const PRECACHE_URLS = [
    '/offline.html',
    '/css/style.css',
    '/icons/icon.svg',
    '/icons/icon-192.png',
    '/icons/badge-72.png',
    '/manifest.json'
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => cache.addAll(PRECACHE_URLS))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
        ).then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;

    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io/')) return;

    if (req.mode === 'navigate') {
        event.respondWith(
            fetch(req).catch(() => caches.match('/offline.html'))
        );
        return;
    }

    event.respondWith(
        fetch(req)
            .then((res) => {
                if (res && res.ok && res.type === 'basic') {
                    const copy = res.clone();
                    caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
                }
                return res;
            })
            .catch(() => caches.match(req))
    );
});

self.addEventListener('push', (event) => {
    let payload = {};
    try {
        payload = event.data ? event.data.json() : {};
    } catch {
        payload = { body: event.data ? event.data.text() : '' };
    }

    const title = payload.title || 'Needit';
    const options = {
        body: payload.body || 'Yeni bir bildiriminiz var.',
        icon: payload.icon || '/icons/icon-192.png',
        badge: payload.badge || '/icons/badge-72.png',
        tag: payload.tag || 'needit-notification',
        renotify: true,
        data: {
            url: payload.url || '/',
            type: payload.type || 'notification',
            ...(payload.data || {})
        }
    };

    event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const data = event.notification.data || {};
    const targetUrl = new URL(data.url || '/', self.location.origin).href;

    event.waitUntil(
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
            const sameOriginClients = windowClients.filter((c) => c.url && c.url.startsWith(self.location.origin));

            if (data.type === 'dm' && sameOriginClients.length > 0) {
                const targetClient = sameOriginClients.find((c) => c.focused) || sameOriginClients[0];
                targetClient.postMessage({
                    type: 'needit:open-dm',
                    senderId: data.senderId || null,
                    senderUsername: data.senderUsername || null
                });
                return targetClient.focus();
            }

            const exactMatch = sameOriginClients.find((c) => c.url === targetUrl);
            if (exactMatch) {
                return exactMatch.focus();
            }

            if (sameOriginClients.length > 0) {
                const client = sameOriginClients.find((c) => c.focused) || sameOriginClients[0];
                if ('navigate' in client) {
                    return client.navigate(targetUrl).then((navigated) => (navigated || client).focus()).catch(() => self.clients.openWindow(targetUrl));
                }
                return client.focus();
            }

            return self.clients.openWindow(targetUrl);
        })
    );
});
