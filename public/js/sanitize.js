export function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function sanitizeRichHtml(html) {
    if (!html) return '';
    if (window.DOMPurify) {
        return window.DOMPurify.sanitize(String(html), {
            ALLOWED_TAGS: [
                'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's',
                'blockquote', 'pre', 'code', 'ol', 'ul', 'li',
                'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'span', 'a'
            ],
            ALLOWED_ATTR: ['href', 'target', 'rel', 'class'],
            ALLOW_DATA_ATTR: false
        });
    }
    return escapeHtml(html);
}

export function stripHtml(html) {
    if (!html) return '';
    const tmp = document.createElement('div');
    tmp.innerHTML = sanitizeRichHtml(html);
    return (tmp.textContent || tmp.innerText || '').replace(/\s+/g, ' ').trim();
}

export function safeUrl(url) {
    if (!url || typeof url !== 'string') return '';
    try {
        const parsed = new URL(url, window.location.origin);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || url.startsWith('data:image/')) {
            return url;
        }
    } catch {
        return '';
    }
    return '';
}

export function parseMedia(post) {
    if (Array.isArray(post.media)) return post.media;
    if (!post.media_url) return [];
    let items = [];
    try {
        const parsed = JSON.parse(post.media_url);
        items = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
        items = [post.media_url];
    }
    return items
        .map((item) => {
            if (typeof item === 'string') {
                const isVideo = post.type === 'video' || /\.(mp4|mov|webm)(\?|$)/i.test(item);
                return { url: item, type: isVideo ? 'video' : 'image' };
            }
            if (item && item.url) {
                return { url: item.url, type: item.type === 'video' ? 'video' : 'image' };
            }
            return null;
        })
        .filter(Boolean);
}

export function parseDateSafe(dateInput) {
    if (dateInput instanceof Date) return dateInput;
    if (typeof dateInput === 'string') {
        const trimmed = dateInput.trim();
        if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(trimmed)) {
            return new Date(`${trimmed.replace(' ', 'T')}Z`);
        }
    }
    return new Date(dateInput);
}

export function formatRelativeTime(dateInput) {
    const date = parseDateSafe(dateInput);
    const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
    if (Number.isNaN(diffSec) || diffSec < 0) return 'Az önce';
    if (diffSec < 60) return 'Az önce';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin} dk önce`;
    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) return `${diffHour} sa önce`;
    const diffDay = Math.floor(diffHour / 24);
    if (diffDay < 30) return `${diffDay} gün önce`;
    return date.toLocaleDateString('tr-TR');
}

export function renderIcon(iconClass, extraClass = '') {
    const clean = typeof iconClass === 'string' && /^bi-[a-z0-9-]+$/i.test(iconClass.trim())
        ? iconClass.trim()
        : 'bi-trophy-fill';
    const extra = extraClass ? ` ${escapeHtml(extraClass)}` : '';
    return `<i class="bi ${clean}${extra}" aria-hidden="true"></i>`;
}


export function formatFullDate(dateInput) {
    return parseDateSafe(dateInput).toLocaleString('tr-TR');
}
