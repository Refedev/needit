const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { request, setupSuite, teardownSuite } = require('./helpers');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const HTML_PAGES = ['index.html', 'login.html', 'welcome.html', 'settings.html', 'create.html', 'post.html', 'profile.html', 'community.html', 'search.html', '404.html', 'offline.html'];

function walkJsFiles(dir) {
    let files = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            files = files.concat(walkJsFiles(full));
        } else if (entry.name.endsWith('.js')) {
            files.push(full);
        }
    }
    return files;
}

describe('Needit Frontend Assets, CSP & Module Integrity Tests', () => {
    let baseUrl;

    before(async () => {
        const ctx = await setupSuite();
        baseUrl = ctx.baseUrl;
    });

    after(async () => {
        await teardownSuite();
    });

    it('serves /api/health, /css/style.css, /vendor/purify.min.js and /socket.io/socket.io.js', async () => {
        const health = await request(baseUrl).get('/api/health');
        assert.equal(health.status, 200);
        assert.equal(health.body.status, 'ok');

        const css = await request(baseUrl).get('/css/style.css');
        assert.equal(css.status, 200);

        const purify = await request(baseUrl).get('/vendor/purify.min.js');
        assert.equal(purify.status, 200);

        const sio = await request(baseUrl).get('/socket.io/socket.io.js');
        assert.equal(sio.status, 200);
    });

    it('contains zero hardcoded light-only Bootstrap classes across HTML and JS modules', () => {
        const htmlFiles = HTML_PAGES.map((p) => path.join(PUBLIC_DIR, p));
        const jsFiles = walkJsFiles(path.join(PUBLIC_DIR, 'js'));
        const forbidden = /\b(btn-light|bg-white|bg-light|text-dark)\b/;

        for (const file of [...htmlFiles, ...jsFiles]) {
            const content = fs.readFileSync(file, 'utf8');
            const match = content.match(forbidden);
            assert.equal(
                Boolean(match),
                false,
                `Found hardcoded light-only class "${match?.[0]}" in ${path.relative(PUBLIC_DIR, file)}`
            );
        }
    });

    it('serves all HTML pages with CSP headers, no inline scripts, and valid local assets', async () => {
        for (const page of HTML_PAGES) {
            const res = await request(baseUrl).get(`/${page}`);
            assert.equal(res.status, 200, `${page} should return 200`);
            assert.ok(res.headers['content-security-policy'], `${page} should include CSP header`);

            const html = res.text;
            // Ensure no inline <script> blocks (every <script> must have src=)
            const scriptTags = [...html.matchAll(/<script\b([^>]*)>/gi)];
            for (const match of scriptTags) {
                assert.match(match[1], /\bsrc\s*=/i, `Inline <script> not allowed in ${page}`);
            }

            // Ensure no inline onclick= / onerror= / onload= handlers
            assert.equal(/\son[a-z]+\s*=/i.test(html), false, `Inline event handler found in ${page}`);

            // Verify every local script src uses root-relative / and resolves 200
            for (const match of scriptTags) {
                const srcMatch = match[1].match(/\bsrc=["']([^"']+)["']/i);
                if (!srcMatch) continue;
                const src = srcMatch[1];
                if (/^https?:\/\//i.test(src)) continue;
                assert.ok(src.startsWith('/'), `Local script src "${src}" in ${page} must be root-relative (start with /)`);
                const assetRes = await request(baseUrl).get(src);
                assert.equal(assetRes.status, 200, `Asset ${src} referenced in ${page} returned ${assetRes.status}`);
            }

            // Verify every local stylesheet href uses root-relative /
            const linkTags = [...html.matchAll(/<link\b([^>]*)>/gi)];
            for (const match of linkTags) {
                const hrefMatch = match[1].match(/\bhref=["']([^"']+)["']/i);
                if (!hrefMatch) continue;
                const href = hrefMatch[1];
                if (/^https?:\/\//i.test(href)) continue;
                assert.ok(href.startsWith('/'), `Local link href "${href}" in ${page} must be root-relative`);
                const assetRes = await request(baseUrl).get(href);
                assert.equal(assetRes.status, 200, `Stylesheet ${href} referenced in ${page} returned ${assetRes.status}`);
            }
        }
    });

    it('serves pretty URLs with dynamic OpenGraph meta tags', async () => {
        for (const p of ['/', '/n/teknoloji', '/search', '/submit', '/login', '/welcome', '/settings']) {
            const res = await request(baseUrl).get(p);
            assert.equal(res.status, 200, `Pretty route ${p} should return 200`);
            assert.match(res.text, /<meta property="og:title"/i, `${p} missing og:title`);
        }
    });

    it('appends ?v= cache-busting query strings automatically to local CSS and JS assets', async () => {
        for (const route of ['/login', '/login.html']) {
            const res = await request(baseUrl).get(route);
            assert.equal(res.status, 200);
            const cssMatch = res.text.match(/href="(\/css\/style\.css\?v=[^"]+)"/);
            const jsMatch = res.text.match(/src="(\/js\/pages\/login\.js\?v=[^"]+)"/);
            assert.ok(cssMatch, `${route} should include versioned /css/style.css?v=`);
            assert.ok(jsMatch, `${route} should include versioned /js/pages/login.js?v=`);

            const cssRes = await request(baseUrl).get(cssMatch[1]);
            assert.equal(cssRes.status, 200);
            const jsRes = await request(baseUrl).get(jsMatch[1]);
            assert.equal(jsRes.status, 200);
        }

        const prevVer = process.env.ASSET_VERSION;
        process.env.ASSET_VERSION = 'manual99';
        try {
            const overrideRes = await request(baseUrl).get('/login');
            assert.equal(overrideRes.status, 200);
            assert.ok(overrideRes.text.includes('/css/style.css?v=manual99'));
            assert.ok(overrideRes.text.includes('/js/pages/login.js?v=manual99'));
        } finally {
            if (prevVer === undefined) delete process.env.ASSET_VERSION;
            else process.env.ASSET_VERSION = prevVer;
        }
    });

    it('sends no-store headers on HTML, sw.js, and unversioned ES modules while rewriting versioned JS imports and SSR navbar shell', async () => {
        for (const p of ['/', '/submit', '/sw.js', '/js/navbar.js']) {
            const res = await request(baseUrl).get(p);
            assert.equal(res.status, 200, `${p} should return 200`);
            assert.match(String(res.headers['cache-control'] || ''), /no-store/i, `${p} missing no-store Cache-Control`);
        }

        const homeRes = await request(baseUrl).get('/');
        assert.match(homeRes.text, /data-ssr-shell="true"/);
        assert.match(homeRes.text, /fonts\.googleapis\.com/);

        const versionedJs = await request(baseUrl).get('/js/pages/feed.js?v=testver');
        assert.equal(versionedJs.status, 200);
        assert.match(versionedJs.text, /\.\.\/navbar\.js\?v=testver/);

        const swRes = await request(baseUrl).get('/sw.js');
        assert.match(swRes.text, /needit-shell-v6/);
        assert.match(swRes.text, /\/js\//);
        assert.match(swRes.text, /\/css\//);
    });

    it('verifies all relative ES module imports in public/js resolve to existing files', () => {
        const jsFiles = walkJsFiles(path.join(PUBLIC_DIR, 'js'));
        assert.ok(jsFiles.length >= 10);

        for (const file of jsFiles) {
            const content = fs.readFileSync(file, 'utf8');
            const imports = [...content.matchAll(/import\s+(?:[\s\S]*?from\s+)?["'](\.[^"']+)["']/g)];
            for (const m of imports) {
                const target = path.resolve(path.dirname(file), m[1]);
                assert.ok(fs.existsSync(target), `Missing import "${m[1]}" in ${path.relative(PUBLIC_DIR, file)}`);
            }
        }
    });

    it('contains zero Unicode emojis across backend and frontend code (uses Bootstrap Icons)', () => {
        const ROOT = path.join(__dirname, '..');
        const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
        const filesToScan = [
            ...HTML_PAGES.map((p) => path.join(PUBLIC_DIR, p)),
            path.join(PUBLIC_DIR, 'css', 'style.css'),
            ...walkJsFiles(path.join(PUBLIC_DIR, 'js')),
            ...walkJsFiles(path.join(ROOT, 'config')),
            ...walkJsFiles(path.join(ROOT, 'routes'))
        ];

        for (const file of filesToScan) {
            const content = fs.readFileSync(file, 'utf8');
            const match = content.match(emojiRe);
            assert.equal(
                Boolean(match),
                false,
                `Unexpected Unicode emoji "${match?.[0]}" in ${path.relative(ROOT, file)}`
            );
        }
    });

    it('uses custom theme-aware confirmDialog instead of window.confirm across public/js', () => {
        const jsFiles = walkJsFiles(path.join(PUBLIC_DIR, 'js'));
        for (const file of jsFiles) {
            const content = fs.readFileSync(file, 'utf8');
            assert.equal(
                /window\.confirm\s*\(/i.test(content),
                false,
                `Native window.confirm() found in ${path.relative(PUBLIC_DIR, file)}`
            );
        }
    });
});
