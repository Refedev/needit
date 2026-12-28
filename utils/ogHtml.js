const fs = require('fs');
const path = require('path');

const STARTUP_VERSION = Math.floor(Date.now() / 1000).toString(36);

const GOOGLE_FONTS_LINKS = [
    '<link rel="preconnect" href="https://fonts.googleapis.com">',
    '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>',
    '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,600;12..96,700;12..96,800&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap">'
].join('\n    ');

const SSR_NAVBAR_SHELL = `<nav class="navbar navbar-expand-lg needit-navbar sticky-top" data-ssr-shell="true">
        <div class="container needit-shell nav-bar-inner">
            <a class="navbar-brand brand-logo fs-4 me-1 me-lg-2" href="/">
                <span class="brand-mark"><i class="bi bi-chat-square-quote-fill" aria-hidden="true"></i></span>
                <span>Needit<span class="brand-dot">.</span></span>
            </a>
            <form class="d-none d-md-block nav-search-slot" role="search">
                <div class="input-group input-group-sm nav-search-group align-items-center">
                    <span class="input-group-text ps-3"><i class="bi bi-search text-muted" aria-hidden="true"></i></span>
                    <input type="search" class="form-control" placeholder="Gönderi, topluluk veya kullanıcı ara..." aria-label="Ara" readonly tabindex="-1">
                    <span class="nav-kbd-trigger d-none d-md-inline-flex" aria-hidden="true"><span>Ctrl K</span></span>
                </div>
            </form>
            <div class="nav-right-actions d-flex align-items-center gap-2 ms-auto" aria-hidden="true">
                <span class="nav-shell-pill d-none d-md-inline-block"></span>
                <span class="nav-shell-circle"></span>
                <span class="nav-shell-circle"></span>
            </div>
        </div>
    </nav>`;

function walkMaxMtimeMs(dirPath) {
    let maxMtime = 0;
    let entries;
    try {
        entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
        return 0;
    }
    for (const entry of entries) {
        const full = path.join(dirPath, entry.name);
        if (entry.isDirectory()) {
            const sub = walkMaxMtimeMs(full);
            if (sub > maxMtime) maxMtime = sub;
        } else if (entry.name.endsWith('.js')) {
            try {
                const m = fs.statSync(full).mtimeMs;
                if (m > maxMtime) maxMtime = m;
            } catch {
                // ignore
            }
        }
    }
    return maxMtime;
}

function resolveJsTreeVersion(publicDir) {
    const envOverride = (process.env.ASSET_VERSION || '').trim();
    if (envOverride) return envOverride;
    if (publicDir) {
        const maxMtime = walkMaxMtimeMs(path.join(path.resolve(publicDir), 'js'));
        if (maxMtime > 0) {
            return Math.floor(maxMtime).toString(36);
        }
    }
    return STARTUP_VERSION;
}

function resolveAssetVersion(assetPath, publicDir) {
    const envOverride = (process.env.ASSET_VERSION || '').trim();
    if (envOverride) return envOverride;

    if (assetPath.startsWith('/js/')) {
        return resolveJsTreeVersion(publicDir);
    }

    if (publicDir) {
        const baseDir = path.resolve(publicDir);
        const fullPath = path.resolve(baseDir, assetPath.slice(1));
        if (fullPath.startsWith(baseDir + path.sep)) {
            try {
                return Math.floor(fs.statSync(fullPath).mtimeMs).toString(36);
            } catch {
                // fallback to startup version
            }
        }
    }

    return STARTUP_VERSION;
}

function rewriteJsModuleImports(jsSource, version) {
    if (!jsSource || typeof jsSource !== 'string' || !version) return jsSource;
    const encoded = encodeURIComponent(version);
    return jsSource
        .replace(/(\bfrom\s*)(["'])(\.[^"'?#\r\n]+\.js)\2/g, `$1$2$3?v=${encoded}$2`)
        .replace(/(\bimport\s*\(\s*)(["'])(\.[^"'?#\r\n]+\.js)\2(\s*\))/g, `$1$2$3?v=${encoded}$2$4`);
}

function injectPerformanceShell(html) {
    if (!html || typeof html !== 'string') return html;
    let out = html;
    if (!out.includes('fonts.googleapis.com')) {
        out = out.replace(
            /(<link\b[^>]*href=["']\/css\/style\.css(?:\?[^"']*)?["'][^>]*>)/i,
            `${GOOGLE_FONTS_LINKS}\n    $1`
        );
    }
    out = out.replace(
        /<header\s+id=["']appNavbar["']\s*><\/header>/i,
        `<header id="appNavbar">${SSR_NAVBAR_SHELL}</header>`
    );
    return out;
}

function appendAssetVersions(html, publicDir) {
    if (!html || typeof html !== 'string') return html;
    return html.replace(
        /\b(href|src)=(["'])(\/(?:css|js)\/[^"'?#]+\.(?:css|js))(\?[^"']*)?\2/gi,
        (match, attr, quote, assetPath, existingQuery = '') => {
            if (/[?&]v=/i.test(existingQuery)) {
                return match;
            }
            const ver = resolveAssetVersion(assetPath, publicDir);
            const sep = existingQuery ? '&' : '?';
            return `${attr}=${quote}${assetPath}${existingQuery}${sep}v=${encodeURIComponent(ver)}${quote}`;
        }
    );
}

function escapeMeta(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function escapeXml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function renderHtmlWithOg(
    templatePath,
    {
        title,
        description,
        url,
        image = null,
        type = 'website',
        jsonLd = null,
        canonicalUrl = null,
        rssUrl = null,
        rssTitle = 'Needit RSS'
    }
) {
    const template = fs.readFileSync(templatePath, 'utf8');
    const safeTitle = escapeMeta(title || 'Needit');
    const safeDesc = escapeMeta(description || 'Needit — Topluluklar, tartışmalar ve paylaşımlar.');
    const safeUrl = escapeMeta(url || '');
    const safeCanonical = escapeMeta(canonicalUrl || url || '');
    const safeType = escapeMeta(type);

    const metaTags = [
        `<meta property="og:site_name" content="Needit">`,
        `<meta property="og:type" content="${safeType}">`,
        `<meta property="og:title" content="${safeTitle}">`,
        `<meta property="og:description" content="${safeDesc}">`,
        safeUrl ? `<meta property="og:url" content="${safeUrl}">` : '',
        safeCanonical ? `<link rel="canonical" href="${safeCanonical}">` : '',
        rssUrl ? `<link rel="alternate" type="application/rss+xml" title="${escapeMeta(rssTitle)}" href="${escapeMeta(rssUrl)}">` : '',
        image ? `<meta property="og:image" content="${escapeMeta(image)}">` : '',
        `<meta name="twitter:card" content="${image ? 'summary_large_image' : 'summary'}">`,
        `<meta name="twitter:title" content="${safeTitle}">`,
        `<meta name="twitter:description" content="${safeDesc}">`,
        jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/<\/script/gi, '<\\/script')}</script>` : ''
    ].filter(Boolean).join('\n    ');

    const html = template
        .replace(/<title>[\s\S]*?<\/title>/i, `<title>${safeTitle}</title>`)
        .replace('<!-- OG_META -->', metaTags);
    return appendAssetVersions(injectPerformanceShell(html), path.dirname(templatePath));
}

module.exports = {
    renderHtmlWithOg,
    appendAssetVersions,
    injectPerformanceShell,
    rewriteJsModuleImports,
    escapeMeta,
    escapeXml
};
