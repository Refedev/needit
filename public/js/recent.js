import { escapeHtml } from './sanitize.js';
import { postUrl } from './routes.js';

const STORAGE_KEY = 'needit_recent_posts';
const VISITED_KEY = 'needit_visited_posts';
const MAX_ITEMS = 5;
const MAX_VISITED = 200;

export function markPostVisited(postId) {
    const id = Number(postId);
    if (!Number.isInteger(id) || id <= 0) return;
    try {
        const raw = localStorage.getItem(VISITED_KEY);
        const list = raw ? JSON.parse(raw) : [];
        const next = [id, ...(Array.isArray(list) ? list.filter((x) => Number(x) !== id) : [])].slice(0, MAX_VISITED);
        localStorage.setItem(VISITED_KEY, JSON.stringify(next));
    } catch {
        // ignore storage quota errors
    }
}

export function isPostVisited(postId) {
    const id = Number(postId);
    if (!Number.isInteger(id) || id <= 0) return false;
    try {
        const raw = localStorage.getItem(VISITED_KEY);
        const list = raw ? JSON.parse(raw) : [];
        return Array.isArray(list) && list.includes(id);
    } catch {
        return false;
    }
}

export function getRecentPosts() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((item) => item && item.id && typeof item.href === 'string' && item.href.startsWith('/'));
    } catch {
        return [];
    }
}

export function recordRecentPost(post) {
    if (!post || !post.id) return;
    markPostVisited(post.id);
    try {
        const entry = {
            id: Number(post.id),
            title: String(post.title || 'Başlıksız Gönderi').slice(0, 120),
            community_name: post.community_name ? String(post.community_name) : null,
            banner_color: post.community_banner_color || '#4a76a8',
            href: postUrl(post),
            score: Number(post.score || 0),
            comment_count: Number(post.comment_count || 0),
            visited_at: Date.now()
        };
        const current = getRecentPosts().filter((p) => Number(p.id) !== entry.id);
        current.unshift(entry);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(current.slice(0, MAX_ITEMS)));
    } catch {
        // ignore storage quota errors
    }
}

export function clearRecentPosts() {
    try {
        localStorage.removeItem(STORAGE_KEY);
        localStorage.removeItem(VISITED_KEY);
    } catch {
        // ignore
    }
}

export function renderRecentPostsWidget(cardId = 'recentPostsCard', listId = 'recentPostsList') {
    const card = document.getElementById(cardId);
    const list = document.getElementById(listId);
    if (!card || !list) return;

    const items = getRecentPosts();
    if (!items.length) {
        card.classList.add('d-none');
        list.innerHTML = '';
        return;
    }

    card.classList.remove('d-none');
    list.innerHTML = items.map((item) => `
        <a href="${escapeHtml(item.href)}" class="d-block py-2 border-bottom last-border-0 text-decoration-none recent-post-item" data-no-hover="true">
            <div class="d-flex align-items-center gap-2 mb-1">
                ${item.community_name
                    ? `<span class="rounded-circle d-inline-block flex-shrink-0" style="width:8px;height:8px;background:${escapeHtml(item.banner_color || '#4a76a8')};"></span>
                       <span class="small fw-semibold text-primary">n/${escapeHtml(item.community_name)}</span>`
                    : '<span class="small text-muted">Genel Akış</span>'
                }
            </div>
            <div class="small fw-semibold text-truncate" style="color: var(--text-main);">${escapeHtml(item.title)}</div>
            <div class="text-muted" style="font-size: 0.72rem;">${item.score} puan &middot; ${item.comment_count} yorum</div>
        </a>
    `).join('');
}
