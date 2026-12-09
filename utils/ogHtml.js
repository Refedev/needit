const fs = require('fs');
const path = require('path');

const STARTUP_VERSION = Math.floor(Date.now() / 1000).toString(36);

function resolveAssetVersion(assetPath, publicDir) {
    const envOverride = (process.env.ASSET_VERSION || '').trim();
    if (envOverride) return envOverride;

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

function renderHtmlWithOg(templatePath, { title, description, url, image = null, type = 'website', jsonLd = null }) {
    const template = fs.readFileSync(templatePath, 'utf8');
    const safeTitle = escapeMeta(title || 'Needit');
    const safeDesc = escapeMeta(description || 'Needit — Topluluklar, tartışmalar ve paylaşımlar.');
    const safeUrl = escapeMeta(url || '');
    const safeType = escapeMeta(type);

    const metaTags = [
        `<meta property="og:site_name" content="Needit">`,
        `<meta property="og:type" content="${safeType}">`,
        `<meta property="og:title" content="${safeTitle}">`,
        `<meta property="og:description" content="${safeDesc}">`,
        safeUrl ? `<meta property="og:url" content="${safeUrl}">` : '',
        image ? `<meta property="og:image" content="${escapeMeta(image)}">` : '',
        `<meta name="twitter:card" content="${image ? 'summary_large_image' : 'summary'}">`,
        `<meta name="twitter:title" content="${safeTitle}">`,
        `<meta name="twitter:description" content="${safeDesc}">`,
        jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/<\/script/gi, '<\\/script')}</script>` : ''
    ].filter(Boolean).join('\n    ');

    const html = template
        .replace(/<title>[\s\S]*?<\/title>/i, `<title>${safeTitle}</title>`)
        .replace('<!-- OG_META -->', metaTags);
    return appendAssetVersions(html, path.dirname(templatePath));
}

module.exports = {
    renderHtmlWithOg,
    appendAssetVersions,
    escapeMeta,
    escapeXml
};
