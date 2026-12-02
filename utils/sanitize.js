const sanitizeHtml = require('sanitize-html');
const AppError = require('./AppError');

const RICH_TEXT_OPTIONS = {
    allowedTags: [
        'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's',
        'blockquote', 'pre', 'code', 'ol', 'ul', 'li',
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'span', 'a'
    ],
    allowedAttributes: {
        a: ['href', 'target', 'rel'],
        '*': ['class']
    },
    allowedClasses: {
        '*': ['ql-*']
    },
    allowedSchemes: ['http', 'https'],
    allowedSchemesByTag: {
        a: ['http', 'https']
    },
    transformTags: {
        a: sanitizeHtml.simpleTransform('a', {
            target: '_blank',
            rel: 'noopener noreferrer nofollow'
        })
    }
};

function sanitizeRichText(html) {
    if (!html || typeof html !== 'string') return '';
    return sanitizeHtml(html, RICH_TEXT_OPTIONS).trim();
}

function stripHtml(html) {
    if (!html || typeof html !== 'string') return '';
    return sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} })
        .replace(/&nbsp;/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function isEmptyRichText(html) {
    return stripHtml(html).length === 0;
}

function validateAvatarUrl(url) {
    if (!url || typeof url !== 'string') {
        throw new AppError(400, 'Geçersiz avatar bağlantısı.');
    }
    let parsed;
    try {
        parsed = new URL(url);
    } catch {
        throw new AppError(400, 'Geçersiz avatar URL formatı.');
    }
    if (parsed.protocol !== 'https:') {
        throw new AppError(400, 'Avatar bağlantısı HTTPS olmalıdır.');
    }
    const allowedHosts = new Set(['api.dicebear.com', 'res.cloudinary.com']);
    if (!allowedHosts.has(parsed.hostname)) {
        throw new AppError(400, 'Yalnızca DiceBear veya Cloudinary avatar bağlantıları kabul edilir.');
    }
    return parsed.toString();
}

function validateHttpUrl(url) {
    if (!url || typeof url !== 'string') {
        throw new AppError(400, 'Geçersiz bağlantı.');
    }
    let parsed;
    try {
        parsed = new URL(url.trim());
    } catch {
        throw new AppError(400, 'Geçerli bir HTTP/HTTPS bağlantısı girin.');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new AppError(400, 'Bağlantı yalnızca http veya https olmalıdır.');
    }
    return parsed.toString();
}

function parseMediaList(mediaUrlRaw, legacyType = 'image') {
    if (!mediaUrlRaw) return [];
    let rawItems = [];
    try {
        const parsed = JSON.parse(mediaUrlRaw);
        rawItems = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
        rawItems = [mediaUrlRaw];
    }

    return rawItems
        .map((item) => {
            if (typeof item === 'string' && item.trim()) {
                const isVideo = legacyType === 'video' || /\.(mp4|mov|webm)(\?|$)/i.test(item);
                return { url: item, type: isVideo ? 'video' : 'image', publicId: null };
            }
            if (item && typeof item === 'object' && typeof item.url === 'string') {
                return {
                    url: item.url,
                    type: item.type === 'video' ? 'video' : 'image',
                    publicId: item.publicId || null
                };
            }
            return null;
        })
        .filter(Boolean);
}

module.exports = {
    sanitizeRichText,
    stripHtml,
    isEmptyRichText,
    validateAvatarUrl,
    validateHttpUrl,
    parseMediaList
};
