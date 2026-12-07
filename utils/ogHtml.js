const fs = require('fs');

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

    return template
        .replace(/<title>[\s\S]*?<\/title>/i, `<title>${safeTitle}</title>`)
        .replace('<!-- OG_META -->', metaTags);
}

module.exports = {
    renderHtmlWithOg,
    escapeMeta,
    escapeXml
};
