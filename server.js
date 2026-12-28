const express = require('express');
const fs = require('fs');
const http = require('http');
const path = require('path');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const rateLimit = require('express-rate-limit');

const { PORT, NODE_ENV, CORS_ORIGIN, TRUST_PROXY } = require('./config/env');
const { initDb, pool, closeDb } = require('./db/database');
const { initSocket } = require('./socket');
const errorHandler = require('./middleware/errorHandler');
const { renderHtmlWithOg, appendAssetVersions, injectPerformanceShell, rewriteJsModuleImports, escapeXml } = require('./utils/ogHtml');
const { stripHtml, parseMediaList } = require('./utils/sanitize');
const { logger, requestLogger } = require('./utils/logger');

const app = express();
app.set('trust proxy', TRUST_PROXY);
const server = http.createServer(app);

const corsOptions = {
    origin: CORS_ORIGIN === '*' ? true : CORS_ORIGIN.split(',').map((s) => s.trim()),
    credentials: true
};

const io = initSocket(server, corsOptions);
app.set('io', io);

// Security Headers
app.use(
    helmet({
        contentSecurityPolicy: {
            directives: {
                defaultSrc: ["'self'"],
                scriptSrc: [
                    "'self'",
                    'https://cdn.jsdelivr.net',
                    'https://cdn.quilljs.com',
                    'https://cdnjs.cloudflare.com'
                ],
                styleSrc: [
                    "'self'",
                    "'unsafe-inline'",
                    'https://cdn.jsdelivr.net',
                    'https://cdn.quilljs.com',
                    'https://cdnjs.cloudflare.com',
                    'https://fonts.googleapis.com'
                ],
                fontSrc: ["'self'", 'https://cdn.jsdelivr.net', 'https://fonts.gstatic.com', 'data:'],
                imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
                mediaSrc: ["'self'", 'blob:', 'https://res.cloudinary.com'],
                connectSrc: ["'self'", 'ws:', 'wss:'],
                objectSrc: ["'none'"],
                upgradeInsecureRequests: null
            }
        }
    })
);

app.use(cors(corsOptions));
app.use(compression());
app.use(requestLogger);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

if (NODE_ENV !== 'test') {
    const apiLimiter = rateLimit({
        windowMs: 15 * 60 * 1000,
        max: 400,
        standardHeaders: true,
        legacyHeaders: false,
        message: { error: 'Çok fazla istek gönderildi. Lütfen biraz bekleyin.' }
    });
    const authLimiter = rateLimit({
        windowMs: 15 * 60 * 1000,
        max: 30,
        standardHeaders: true,
        legacyHeaders: false,
        message: { error: 'Çok fazla kimlik doğrulama denemesi. Lütfen daha sonra tekrar deneyin.' }
    });
    app.use('/api', apiLimiter);
    app.use('/api/auth/login', authLimiter);
    app.use('/api/auth/register', authLimiter);
    app.use('/api/auth/forgot-password', authLimiter);
    app.use('/api/auth/reset-password', authLimiter);
    app.use('/api/auth/resend-verification', authLimiter);
    app.use('/api/auth/google', authLimiter);
    app.use('/api/auth/google/callback', authLimiter);

    const feedbackLimiter = rateLimit({
        windowMs: 15 * 60 * 1000,
        max: 20,
        standardHeaders: true,
        legacyHeaders: false,
        message: { error: 'Çok fazla geri bildirim gönderildi. Lütfen biraz bekleyin.' }
    });
    app.post('/api/feedback', feedbackLimiter);
}

// Static assets & DOMPurify vendor script
const PUBLIC_DIR = path.join(__dirname, 'public');
app.get('/vendor/purify.min.js', (_req, res) => {
    res.sendFile(path.join(__dirname, 'node_modules', 'dompurify', 'dist', 'purify.min.js'));
});

// Pretty URL Routes with Dynamic OpenGraph Meta Tags
function fullUrl(req) {
    return `${req.protocol}://${req.get('host')}${req.originalUrl}`;
}

function sendHtml(res, html) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    return res.type('html').send(html);
}

app.get('/', (req, res) => {
    sendHtml(res, renderHtmlWithOg(path.join(PUBLIC_DIR, 'index.html'), {
        title: 'Needit — Topluluklar, Tartışmalar ve Paylaşımlar',
        description: 'Topluluklara katıl, içerik paylaş, tartış ve keşfet.',
        url: fullUrl(req),
        rssUrl: '/rss.xml',
        rssTitle: 'Needit — Son Gönderiler RSS'
    }));
});

app.get('/login', (req, res) => {
    sendHtml(res, renderHtmlWithOg(path.join(PUBLIC_DIR, 'login.html'), {
        title: 'Needit — Giriş Yap',
        description: 'Needit hesabına giriş yap veya yeni hesap oluştur.',
        url: fullUrl(req)
    }));
});

app.get('/verify-email', (req, res) => {
    sendHtml(res, renderHtmlWithOg(path.join(PUBLIC_DIR, 'login.html'), {
        title: 'Needit — E-posta Doğrulama',
        description: 'Needit hesabınızın e-posta adresini doğrulayın.',
        url: fullUrl(req)
    }));
});

app.get('/reset-password', (req, res) => {
    sendHtml(res, renderHtmlWithOg(path.join(PUBLIC_DIR, 'login.html'), {
        title: 'Needit — Şifre Sıfırlama',
        description: 'Needit hesabınız için yeni şifre belirleyin.',
        url: fullUrl(req)
    }));
});

app.get('/welcome', (req, res) => {
    sendHtml(res, renderHtmlWithOg(path.join(PUBLIC_DIR, 'welcome.html'), {
        title: 'Needit — Hoş Geldin!',
        description: 'Kullanıcı adını seç, profilini tamamla ve Needit topluluklarını keşfet.',
        url: fullUrl(req)
    }));
});

app.get('/settings', (req, res) => {
    sendHtml(res, renderHtmlWithOg(path.join(PUBLIC_DIR, 'settings.html'), {
        title: 'Needit — Ayarlar & Geri Bildirim',
        description: 'Hesap ayarları, görünüm tercihleri ve açık beta geri bildirim panosu.',
        url: fullUrl(req)
    }));
});

app.get('/feedback', (_req, res) => {
    res.redirect(302, '/settings?tab=feedback');
});

app.get('/submit', (req, res) => {
    sendHtml(res, renderHtmlWithOg(path.join(PUBLIC_DIR, 'create.html'), {
        title: 'Needit — Gönderi Oluştur',
        description: 'Topluluğunda yeni bir gönderi, bağlantı veya anket paylaş.',
        url: fullUrl(req)
    }));
});

app.get('/search', (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    sendHtml(res, renderHtmlWithOg(path.join(PUBLIC_DIR, 'search.html'), {
        title: q ? `${q} — Needit Arama` : 'Needit — Arama',
        description: 'Gönderi, topluluk ve kullanıcı ara.',
        url: fullUrl(req)
    }));
});

app.get('/m/:id', async (req, res) => {
    const id = Number(req.params.id);
    let title = 'Needit — Özel Akış';
    let description = 'Seçilmiş topluluklardan oluşan özel Needit akışı.';
    if (Number.isInteger(id) && id > 0) {
        try {
            const feedRes = await pool.query(
                'SELECT name, description, is_public FROM custom_feeds WHERE id = $1',
                [id]
            );
            const f = feedRes.rows[0];
            if (f && f.is_public) {
                title = `${f.name} — Needit Özel Akış`;
                if (f.description) description = f.description;
            }
        } catch {
            // fallback to default metadata
        }
    }
    sendHtml(res, renderHtmlWithOg(path.join(PUBLIC_DIR, 'index.html'), {
        title,
        description,
        url: fullUrl(req)
    }));
});

app.get('/rss.xml', async (req, res) => {
    const origin = `${req.protocol}://${req.get('host')}`;
    try {
        const postsRes = await pool.query(
            `SELECT p.id, p.title, p.content, p.created_at, u.username, c.name AS community_name
             FROM posts p
             JOIN users u ON u.id = p.user_id
             LEFT JOIN communities c ON c.id = p.community_id
             WHERE p.is_removed = FALSE AND p.is_nsfw = FALSE
             ORDER BY p.created_at DESC
             LIMIT 25`
        );

        const itemsXml = postsRes.rows.map((p) => {
            const link = p.community_name
                ? `${origin}/n/${encodeURIComponent(p.community_name)}/comments/${p.id}`
                : `${origin}/comments/${p.id}`;
            const summary = stripHtml(p.content || '').slice(0, 300);
            const titleText = p.community_name
                ? `[n/${p.community_name}] ${p.title || 'Gönderi'}`
                : (p.title || 'Gönderi');
            return `<item>
      <title>${escapeXml(titleText)}</title>
      <link>${escapeXml(link)}</link>
      <guid isPermaLink="true">${escapeXml(link)}</guid>
      <pubDate>${new Date(p.created_at).toUTCString()}</pubDate>
      <author>${escapeXml(p.username)}</author>
      <description>${escapeXml(summary)}</description>
    </item>`;
        }).join('\n    ');

        const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>${escapeXml('Needit — Son Gönderiler')}</title>
    <link>${escapeXml(`${origin}/`)}</link>
    <description>${escapeXml('Needit topluluklarından en güncel paylaşımlar ve tartışmalar.')}</description>
    ${itemsXml}
  </channel>
</rss>`;
        res.type('application/rss+xml').send(rssXml);
    } catch {
        res.status(500).type('text/plain').send('RSS akışı oluşturulamadı.');
    }
});

async function serveCommunityRss(req, res) {
    const name = String(req.params.name || '').toLowerCase();
    const origin = `${req.protocol}://${req.get('host')}`;
    try {
        const commRes = await pool.query('SELECT id, name, display_name, description FROM communities WHERE name = $1', [name]);
        const comm = commRes.rows[0];
        if (!comm) {
            return res.status(404).type('text/plain').send('Topluluk bulunamadı.');
        }

        const postsRes = await pool.query(
            `SELECT p.id, p.title, p.content, p.created_at, u.username
             FROM posts p
             JOIN users u ON u.id = p.user_id
             WHERE p.community_id = $1 AND p.is_removed = FALSE AND p.is_nsfw = FALSE
             ORDER BY p.created_at DESC
             LIMIT 25`,
            [comm.id]
        );

        const itemsXml = postsRes.rows.map((p) => {
            const link = `${origin}/n/${encodeURIComponent(comm.name)}/comments/${p.id}`;
            const summary = stripHtml(p.content || '').slice(0, 300);
            return `<item>
      <title>${escapeXml(p.title || 'Gönderi')}</title>
      <link>${escapeXml(link)}</link>
      <guid isPermaLink="true">${escapeXml(link)}</guid>
      <pubDate>${new Date(p.created_at).toUTCString()}</pubDate>
      <author>${escapeXml(p.username)}</author>
      <description>${escapeXml(summary)}</description>
    </item>`;
        }).join('\n    ');

        const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>${escapeXml(`n/${comm.name} — ${comm.display_name}`)}</title>
    <link>${escapeXml(`${origin}/n/${encodeURIComponent(comm.name)}`)}</link>
    <description>${escapeXml(comm.description || 'Needit topluluk akışı')}</description>
    ${itemsXml}
  </channel>
</rss>`;
        res.type('application/rss+xml').send(rssXml);
    } catch {
        res.status(500).type('text/plain').send('RSS akışı oluşturulamadı.');
    }
}

app.get('/n/:name.rss', serveCommunityRss);
app.get('/n/:name/rss', serveCommunityRss);

app.get('/n/:name', async (req, res) => {
    const name = String(req.params.name || '').toLowerCase();
    let title = `n/${name} — Needit`;
    let description = `n/${name} topluluğundaki en güncel paylaşımlar ve tartışmalar.`;
    let image = null;
    try {
        const commRes = await pool.query(
            'SELECT display_name, description, banner_url, icon_url FROM communities WHERE name = $1',
            [name]
        );
        if (commRes.rows[0]) {
            const c = commRes.rows[0];
            title = `n/${name} — ${c.display_name}`;
            if (c.description) description = c.description;
            image = c.banner_url || c.icon_url || null;
        }
    } catch {
        // fallback to default metadata
    }
    sendHtml(res, renderHtmlWithOg(path.join(PUBLIC_DIR, 'community.html'), {
        title,
        description,
        url: fullUrl(req),
        image,
        rssUrl: `/n/${encodeURIComponent(name)}.rss`,
        rssTitle: `n/${name} RSS`
    }));
});

async function servePostPrettyRoute(req, res) {
    const id = Number(req.params.id);
    let title = 'Needit — Gönderi';
    let description = 'Needit topluluk tartışması.';
    let image = null;
    let jsonLd = null;

    if (Number.isInteger(id) && id > 0) {
        try {
            const pRes = await pool.query(
                `SELECT p.title, p.content, p.media_url, p.type, p.created_at, p.is_removed, p.is_nsfw,
                        c.name AS community_name, u.username
                 FROM posts p
                 JOIN users u ON p.user_id = u.id
                 LEFT JOIN communities c ON p.community_id = c.id
                 WHERE p.id = $1`,
                [id]
            );
            const post = pRes.rows[0];
            if (post && !post.is_removed) {
                title = post.community_name ? `${post.title} : n/${post.community_name}` : (post.title || title);
                const plain = stripHtml(post.content || '');
                if (plain) description = plain.slice(0, 180);
                if (!post.is_nsfw) {
                    const media = parseMediaList(post.media_url, post.type);
                    const firstImg = media.find((m) => m.type === 'image');
                    if (firstImg) image = firstImg.url;
                }
                jsonLd = {
                    '@context': 'https://schema.org',
                    '@type': 'DiscussionForumPosting',
                    headline: post.title || 'Gönderi',
                    text: plain ? plain.slice(0, 500) : '',
                    url: fullUrl(req),
                    datePublished: new Date(post.created_at).toISOString(),
                    author: {
                        '@type': 'Person',
                        name: post.username
                    },
                    ...(image ? { image } : {})
                };
            }
        } catch {
            // fallback to default metadata
        }
    }

    sendHtml(res, renderHtmlWithOg(path.join(PUBLIC_DIR, 'post.html'), {
        title,
        description,
        url: fullUrl(req),
        image,
        type: 'article',
        jsonLd
    }));
}

app.get('/n/:name/comments/:id', servePostPrettyRoute);
app.get('/n/:name/comments/:id/:slug', servePostPrettyRoute);
app.get('/comments/:id', servePostPrettyRoute);
app.get('/comments/:id/:slug', servePostPrettyRoute);

app.get('/u/:username', async (req, res) => {
    const username = String(req.params.username || '');
    let title = `u/${username} — Needit`;
    let description = `${username} profili, gönderileri ve yorumları.`;
    let image = null;
    try {
        const uRes = await pool.query('SELECT username, bio, avatar_url FROM users WHERE username = $1', [username]);
        if (uRes.rows[0]) {
            const u = uRes.rows[0];
            title = `u/${u.username} — Needit`;
            if (u.bio) description = u.bio;
            if (u.avatar_url) image = u.avatar_url;
        }
    } catch {
        // fallback to default metadata
    }
    sendHtml(res, renderHtmlWithOg(path.join(PUBLIC_DIR, 'profile.html'), {
        title,
        description,
        url: fullUrl(req),
        image,
        type: 'profile'
    }));
});

app.get('/robots.txt', (req, res) => {
    const origin = `${req.protocol}://${req.get('host')}`;
    res.type('text/plain').send(
        `User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: ${origin}/sitemap.xml\n`
    );
});

app.get('/sitemap.xml', async (req, res) => {
    const origin = `${req.protocol}://${req.get('host')}`;
    try {
        const [commsRes, postsRes] = await Promise.all([
            pool.query('SELECT name, created_at FROM communities ORDER BY name ASC LIMIT 200'),
            pool.query(
                `SELECT p.id, p.updated_at, c.name AS community_name
                 FROM posts p
                 LEFT JOIN communities c ON p.community_id = c.id
                 WHERE p.is_removed = FALSE AND p.is_nsfw = FALSE
                 ORDER BY p.created_at DESC
                 LIMIT 100`
            )
        ]);

        const urls = [`<url><loc>${escapeXml(origin)}/</loc><changefreq>hourly</changefreq><priority>1.0</priority></url>`];
        for (const c of commsRes.rows) {
            const commLastmod = c.created_at ? `<lastmod>${new Date(c.created_at).toISOString()}</lastmod>` : '';
            urls.push(`<url><loc>${escapeXml(`${origin}/n/${encodeURIComponent(c.name)}`)}</loc>${commLastmod}<changefreq>daily</changefreq><priority>0.8</priority></url>`);
        }
        for (const p of postsRes.rows) {
            const loc = p.community_name
                ? `${origin}/n/${encodeURIComponent(p.community_name)}/comments/${p.id}`
                : `${origin}/comments/${p.id}`;
            const lastmod = p.updated_at ? `<lastmod>${new Date(p.updated_at).toISOString()}</lastmod>` : '';
            urls.push(`<url><loc>${escapeXml(loc)}</loc>${lastmod}<changefreq>weekly</changefreq><priority>0.6</priority></url>`);
        }

        res.type('application/xml').send(
            `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>`
        );
    } catch {
        res.status(500).type('text/plain').send('Sitemap oluşturulamadı.');
    }
});

const JS_PUBLIC_DIR = path.join(PUBLIC_DIR, 'js') + path.sep;
const CSS_PUBLIC_DIR = path.join(PUBLIC_DIR, 'css') + path.sep;
const SW_PUBLIC_PATH = path.join(PUBLIC_DIR, 'sw.js');
app.get(/^\/[a-z0-9_-]+\.html$/i, (req, res, next) => {
    const filePath = path.join(PUBLIC_DIR, path.basename(req.path));
    if (!fs.existsSync(filePath)) return next();
    sendHtml(res, appendAssetVersions(injectPerformanceShell(fs.readFileSync(filePath, 'utf8')), PUBLIC_DIR));
});

app.get(/^\/js\/(.+\.js)$/i, (req, res, next) => {
    const rel = String(req.params[0] || '').replace(/^\/+/, '');
    const fullPath = path.resolve(JS_PUBLIC_DIR, rel);
    if (!fullPath.startsWith(JS_PUBLIC_DIR) || !fs.existsSync(fullPath)) {
        return next();
    }
    const ver = typeof req.query.v === 'string' ? req.query.v.trim() : '';
    if (ver) {
        const src = fs.readFileSync(fullPath, 'utf8');
        res.set('Cache-Control', NODE_ENV === 'production' ? 'public, max-age=31536000, immutable' : 'public, max-age=3600');
        return res.type('application/javascript; charset=utf-8').send(rewriteJsModuleImports(src, ver));
    }
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    return res.sendFile(fullPath);
});

app.use(express.static(PUBLIC_DIR, {
    etag: true,
    maxAge: NODE_ENV === 'production' ? '1d' : 0,
    setHeaders(res, filePath) {
        if (filePath === SW_PUBLIC_PATH) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
            return;
        }
        const isJsOrCss =
            (filePath.startsWith(JS_PUBLIC_DIR) && filePath.endsWith('.js')) ||
            (filePath.startsWith(CSS_PUBLIC_DIR) && filePath.endsWith('.css'));
        if (isJsOrCss) {
            if (!res.req?.query?.v) {
                res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
            } else if (NODE_ENV === 'production') {
                res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            }
        }
    }
}));

// API Routes
app.get('/api/health', async (_req, res) => {
    try {
        await pool.query('SELECT 1');
        res.json({
            status: 'ok',
            db: 'connected',
            uptime: Math.floor(process.uptime()),
            timestamp: new Date().toISOString()
        });
    } catch {
        res.status(503).json({
            status: 'error',
            db: 'disconnected',
            uptime: Math.floor(process.uptime()),
            timestamp: new Date().toISOString()
        });
    }
});

app.use('/api/auth', require('./routes/auth'));
app.use('/api/users', require('./routes/users'));
app.use('/api/communities', require('./routes/communities'));
app.use('/api/posts', require('./routes/posts'));
app.use('/api/comments', require('./routes/comments'));
app.use('/api/dm', require('./routes/dm'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/feeds', require('./routes/feeds'));
app.use('/api/feedback', require('./routes/feedback'));

// 404 for unknown API paths
app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API uç noktası bulunamadı.' });
});

// Custom 404 HTML page for unknown web paths
app.use((_req, res) => {
    sendHtml(
        res.status(404),
        appendAssetVersions(injectPerformanceShell(fs.readFileSync(path.join(PUBLIC_DIR, '404.html'), 'utf8')), PUBLIC_DIR)
    );
});

// Centralized Error Handler
app.use(errorHandler);

async function startServer(listenPort = PORT) {
    await initDb();
    return new Promise((resolve) => {
        server.listen(listenPort, () => {
            if (NODE_ENV !== 'test') {
                console.log(`Needit server running on http://localhost:${listenPort}`);
            }
            resolve(server);
        });
    });
}

if (require.main === module) {
    let shuttingDown = false;
    const shutdown = (signal) => {
        if (shuttingDown) return;
        shuttingDown = true;
        logger.info('graceful_shutdown_started', { signal });
        const forceTimer = setTimeout(() => {
            logger.error('graceful_shutdown_timeout');
            process.exit(1);
        }, 1000);
        forceTimer.unref();

        server.close(async () => {
            try {
                await new Promise((resolve) => io.close(() => resolve()));
                await closeDb();
                logger.info('graceful_shutdown_completed');
                process.exit(0);
            } catch (err) {
                logger.error('graceful_shutdown_error', { error: err?.message });
                process.exit(1);
            }
        });
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));

    startServer().catch((err) => {
        console.error('Failed to start server:', err);
        process.exit(1);
    });
}

module.exports = {
    app,
    server,
    io,
    startServer
};
