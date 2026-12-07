const TR_MAP = {
    'ğ': 'g',
    'Ğ': 'g',
    'ü': 'u',
    'Ü': 'u',
    'ş': 's',
    'Ş': 's',
    'ı': 'i',
    'İ': 'i',
    'ö': 'o',
    'Ö': 'o',
    'ç': 'c',
    'Ç': 'c'
};

export function slugify(text) {
    if (!text || typeof text !== 'string') return 'gonderi';
    const mapped = text.replace(/[ğĞüÜşŞıİöÖçÇ]/g, (ch) => TR_MAP[ch] || ch);
    const cleaned = mapped
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 72)
        .replace(/-+$/g, '');
    return cleaned || 'gonderi';
}

export function postUrl(post) {
    if (!post || !post.id) return '/';
    const slug = post.slug || slugify(post.title);
    if (post.community_name) {
        return `/n/${encodeURIComponent(post.community_name)}/comments/${post.id}/${slug}`;
    }
    return `/comments/${post.id}/${slug}`;
}

export function communityUrl(name) {
    return `/n/${encodeURIComponent(name || 'genel')}`;
}

export function profileUrl(username) {
    return `/u/${encodeURIComponent(username)}`;
}

export function parseCommunityFromLocation() {
    const m = window.location.pathname.match(/^\/n\/([^/]+)/i);
    if (m) return decodeURIComponent(m[1]).toLowerCase();
    const params = new URLSearchParams(window.location.search);
    return (params.get('name') || 'genel').toLowerCase();
}

export function parsePostIdFromLocation() {
    const m1 = window.location.pathname.match(/^\/n\/[^/]+\/comments\/(\d+)/i);
    if (m1) return m1[1];
    const m2 = window.location.pathname.match(/^\/comments\/(\d+)/i);
    if (m2) return m2[1];
    const params = new URLSearchParams(window.location.search);
    return params.get('id');
}

export function parseUsernameFromLocation() {
    const m = window.location.pathname.match(/^\/u\/([^/]+)/i);
    if (m) return decodeURIComponent(m[1]);
    const params = new URLSearchParams(window.location.search);
    return params.get('user');
}
