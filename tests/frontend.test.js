const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { request, setupSuite, teardownSuite } = require('./helpers');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const HTML_PAGES = ['index.html', 'login.html', 'create.html', 'post.html', 'profile.html', 'community.html'];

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

            // Verify every local script src resolves 200
            for (const match of scriptTags) {
                const srcMatch = match[1].match(/\bsrc=["']([^"']+)["']/i);
                if (!srcMatch) continue;
                const src = srcMatch[1];
                if (/^https?:\/\//i.test(src)) continue;
                const assetPath = src.startsWith('/') ? src : `/${src}`;
                const assetRes = await request(baseUrl).get(assetPath);
                assert.equal(assetRes.status, 200, `Asset ${assetPath} referenced in ${page} returned ${assetRes.status}`);
            }
        }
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
});
