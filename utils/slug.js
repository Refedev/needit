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

function slugify(text) {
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

function buildPostPath(post) {
    const slug = slugify(post.title);
    if (post.community_name) {
        return `/n/${encodeURIComponent(post.community_name)}/comments/${post.id}/${slug}`;
    }
    return `/comments/${post.id}/${slug}`;
}

module.exports = {
    slugify,
    buildPostPath
};
