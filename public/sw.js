const CACHE_NAME = 'needit-shell-v6';
const ASSET_CACHE = 'needit-assets-v6';
const PRECACHE_URLS = [
    '/offline.html',
    '/icons/icon.svg',
    '/icons/icon-192.png',
    '/icons/badge-72.png',
    '/manifest.json'
];
const SHELL_PREWARM = [
    ['/', '/__shell/home'],
    ['/settings', '/__shell/settings'],
    ['/submit', '/__shell/submit'],
    ['/search', '/__shell/search']
];

function resolveShellKey(pathname) {
    if (pathname === '/' || pathname === '/index.html' || pathname.startsWith('/m/')) return '/__shell/home';
    if (pathname === '/settings' || pathname === '/settings.html') return '/__shell/settings';
    if (pathname === '/submit' || pathname === '/create.html') return '/__shell/submit';
    if (pathname === '/search' || pathname === '/search.html') return '/__shell/search';
    if (pathname === '/login' || pathname === '/login.html' || pathname === '/verify-email' || pathname === '/reset-password') return '/__shell/login';
    if (pathname === '/welcome' || pathname === '/welcome.html') return '/__shell/welcome';
    if (pathname.startsWith('/n/') && !pathname.endsWith('.rss') && !pathname.endsWith('/rss') && !pathname.includes('/comments/')) return '/__shell/community';
    if (pathname.startsWith('/comments/') || pathname.includes('/comments/')) return '/__shell/post';
    if (pathname.startsWith('/u/')) return '/__shell/profile';
    return null;
}

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then(async (cache) => {
                await cache.addAll(PRECACHE_URLS);
                await Promise.allSettled(
                    SHELL_PREWARM.map(async ([url, key]) => {
                        const res = await fetch(url, { cache: 'no-store' });
                        if (res && res.ok) {
                            await cache.put(key, res.clone());
                        }
                    })
                );
            })
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(keys.filter((k) => k !== CACHE_NAME && k !== ASSET_CACHE).map((k) => caches.delete(k)))
        ).then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;

    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io/') || url.pathname === '/sw.js') {
        return;
    }

    const isJsOrCss =
        url.pathname.startsWith('/js/') ||
        url.pathname.startsWith('/css/') ||
        url.pathname.startsWith('/vendor/');

    if (isJsOrCss) {
        if (!url.searchParams.has('v') && !url.pathname.startsWith('/vendor/')) {
            return;
        }
        event.respondWith(
            caches.open(ASSET_CACHE).then(async (cache) => {
                const cached = await cache.match(req);
                if (cached) return cached;
                const res = await fetch(req);
                if (res && res.ok && res.type === 'basic') {
                    cache.put(req, res.clone());
                }
                return res;
            })
        );
        return;
    }

    if (req.mode === 'navigate') {
        const shellKey = resolveShellKey(url.pathname);
        const isManualReload = req.cache === 'no-cache' || req.cache === 'reload';

        if (isManualReload || !shellKey) {
            event.respondWith(
                fetch(req, { cache: 'no-store' })
                    .then((res) => {
                        if (res && res.ok && res.type === 'basic' && shellKey) {
                            const copy = res.clone();
                            caches.open(CACHE_NAME).then((cache) => cache.put(shellKey, copy));
                        }
                        return res;
                    })
                    .catch(async () => {
                        if (shellKey) {
                            const fallbackShell = await caches.match(shellKey);
                            if (fallbackShell) return fallbackShell;
                        }
                        return caches.match('/offline.html');
                    })
            );
            return;
        }

        event.respondWith(
            caches.open(CACHE_NAME).then(async (cache) => {
                const cachedShell = await cache.match(shellKey);
                const networkUpdate = fetch(req, { cache: 'no-store' })
                    .then((res) => {
                        if (res && res.ok && res.type === 'basic') {
                            cache.put(shellKey, res.clone());
                        }
                        return res;
                    })
                    .catch(() => null);

                if (cachedShell) {
                    event.waitUntil(networkUpdate);
                    return cachedShell;
                }
                const liveRes = await networkUpdate;
                return liveRes || caches.match('/offline.html');
            })
        );
        return;
    }

    event.respondWith(
        fetch(req)
            .then((res) => {
                if (res && res.ok && res.type === 'basic') {
                    const copy = res.clone();
                    caches.open(ASSET_CACHE).then((cache) => cache.put(req, copy));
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
