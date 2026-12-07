import { apiFetch } from './api.js';
import { getCurrentUser, requireAuthOrRedirect } from './state.js';
import { escapeHtml, safeUrl } from './sanitize.js';
import { showToast } from './toast.js';
import { communityUrl, profileUrl } from './routes.js';

const cache = new Map();
let showTimer = null;
let hideTimer = null;
let activeTrigger = null;
let cardEl = null;

function ensureHoverCard() {
    if (cardEl) return cardEl;
    cardEl = document.createElement('div');
    cardEl.id = 'needitHoverCard';
    cardEl.className = 'hover-card d-none';
    cardEl.setAttribute('data-no-hover', 'true');
    document.body.appendChild(cardEl);

    cardEl.addEventListener('mouseenter', () => {
        clearTimeout(hideTimer);
    });
    cardEl.addEventListener('mouseleave', () => {
        scheduleHide();
    });

    cardEl.addEventListener('click', async (e) => {
        const followBtn = e.target.closest('[data-hc-follow]');
        if (followBtn) {
            e.preventDefault();
            if (!requireAuthOrRedirect()) return;
            const username = followBtn.dataset.hcFollow;
            const wasFollowing = followBtn.dataset.active === '1';
            const nextFollowing = !wasFollowing;
            followBtn.dataset.active = nextFollowing ? '1' : '0';
            followBtn.textContent = nextFollowing ? 'Takip Ediliyor' : 'Takip Et';
            followBtn.className = `btn btn-sm ${nextFollowing ? 'btn-soft' : 'btn-primary'} rounded-pill px-3 fw-semibold`;
            try {
                const res = await apiFetch(`/users/profile/${encodeURIComponent(username)}/follow`, { method: 'POST' });
                const entry = cache.get(`u:${username.toLowerCase()}`);
                if (entry) {
                    entry.is_following = Boolean(res.following);
                    entry.follower_count = res.follower_count;
                }
            } catch (err) {
                followBtn.dataset.active = wasFollowing ? '1' : '0';
                followBtn.textContent = wasFollowing ? 'Takip Ediliyor' : 'Takip Et';
                followBtn.className = `btn btn-sm ${wasFollowing ? 'btn-soft' : 'btn-primary'} rounded-pill px-3 fw-semibold`;
                showToast(err.message || 'İşlem başarısız.', 'danger');
            }
            return;
        }

        const joinBtn = e.target.closest('[data-hc-join]');
        if (joinBtn) {
            e.preventDefault();
            if (!requireAuthOrRedirect()) return;
            const commName = joinBtn.dataset.hcJoin;
            const wasJoined = joinBtn.dataset.active === '1';
            const nextJoined = !wasJoined;
            joinBtn.dataset.active = nextJoined ? '1' : '0';
            joinBtn.textContent = nextJoined ? 'Ayrıl' : 'Katıl';
            joinBtn.className = `btn btn-sm ${nextJoined ? 'btn-soft' : 'btn-primary'} rounded-pill px-3 fw-semibold`;
            try {
                const res = await apiFetch(`/communities/${encodeURIComponent(commName)}/join`, { method: 'POST' });
                const entry = cache.get(`n:${commName.toLowerCase()}`);
                if (entry) {
                    entry.is_member = Boolean(res.joined);
                    entry.member_count = res.member_count;
                }
            } catch (err) {
                joinBtn.dataset.active = wasJoined ? '1' : '0';
                joinBtn.textContent = wasJoined ? 'Ayrıl' : 'Katıl';
                joinBtn.className = `btn btn-sm ${wasJoined ? 'btn-soft' : 'btn-primary'} rounded-pill px-3 fw-semibold`;
                showToast(err.message || 'İşlem başarısız.', 'danger');
            }
        }
    });

    return cardEl;
}

function parseHoverTarget(link) {
    if (!link) return null;
    if (link.closest('#needitHoverCard, .nav-profile-pill, .mobile-bottom-nav, .dropdown-menu, [data-no-hover="true"]')) {
        return null;
    }
    try {
        const parsed = new URL(link.href, window.location.origin);
        if (parsed.origin !== window.location.origin) return null;
        const userMatch = parsed.pathname.match(/^\/u\/([^/]+)$/i);
        if (userMatch) {
            return { kind: 'user', name: decodeURIComponent(userMatch[1]) };
        }
        const commMatch = parsed.pathname.match(/^\/n\/([^/]+)$/i);
        if (commMatch) {
            return { kind: 'community', name: decodeURIComponent(commMatch[1]).toLowerCase() };
        }
    } catch {
        return null;
    }
    return null;
}

function positionCard(el, anchor) {
    const rect = anchor.getBoundingClientRect();
    const cardRect = el.getBoundingClientRect();
    const margin = 10;

    let top = rect.bottom + 8;
    if (top + cardRect.height > window.innerHeight - margin) {
        top = Math.max(margin, rect.top - cardRect.height - 8);
    }

    let left = rect.left;
    if (left + cardRect.width > window.innerWidth - margin) {
        left = window.innerWidth - cardRect.width - margin;
    }
    left = Math.max(margin, left);

    el.style.top = `${Math.round(top)}px`;
    el.style.left = `${Math.round(left)}px`;
}

function renderUserHoverHtml(user) {
    const me = getCurrentUser();
    const isMe = me && me.username === user.username;
    const avatar = safeUrl(user.avatar_url);
    const bio = user.bio ? String(user.bio).slice(0, 110) : 'Henüz biyografi eklenmemiş.';

    return `
        <div class="d-flex align-items-center justify-content-between gap-2 mb-2">
            <a href="${profileUrl(user.username)}" class="d-flex align-items-center gap-2 text-decoration-none min-w-0" style="color: var(--text-main);">
                ${avatar
                    ? `<img src="${escapeHtml(avatar)}" class="rounded-circle object-fit-cover flex-shrink-0" style="width:40px;height:40px;" alt="">`
                    : `<div class="post-avatar mb-0 flex-shrink-0" style="width:40px;height:40px;font-size:1rem;">${escapeHtml(user.username.charAt(0).toUpperCase())}</div>`
                }
                <div class="min-w-0">
                    <div class="fw-bold small text-truncate">u/${escapeHtml(user.username)}</div>
                    <div class="text-muted" style="font-size:0.74rem;">${user.karma ?? 0} Karma &middot; ${user.follower_count ?? 0} Takipçi</div>
                </div>
            </a>
            ${!isMe ? `
                <button type="button" class="btn btn-sm ${user.is_following ? 'btn-soft' : 'btn-primary'} rounded-pill px-3 fw-semibold flex-shrink-0" data-hc-follow="${escapeHtml(user.username)}" data-active="${user.is_following ? '1' : '0'}">
                    ${user.is_following ? 'Takip Ediliyor' : 'Takip Et'}
                </button>
            ` : ''}
        </div>
        <p class="small text-muted mb-0">${escapeHtml(bio)}${user.bio && user.bio.length > 110 ? '...' : ''}</p>
    `;
}

function renderCommunityHoverHtml(comm) {
    const iconUrl = safeUrl(comm.icon_url);
    const desc = comm.description ? String(comm.description).slice(0, 110) : 'Topluluk açıklaması henüz eklenmemiş.';

    return `
        <div class="d-flex align-items-center justify-content-between gap-2 mb-2">
            <a href="${communityUrl(comm.name)}" class="d-flex align-items-center gap-2 text-decoration-none min-w-0" style="color: var(--text-main);">
                ${iconUrl
                    ? `<img src="${escapeHtml(iconUrl)}" class="community-avatar object-fit-cover" style="width:40px;height:40px;" alt="">`
                    : `<span class="community-avatar" style="width:40px;height:40px;font-size:1rem;background:${escapeHtml(comm.banner_color || '#4a76a8')};">${escapeHtml(comm.name.charAt(0).toUpperCase())}</span>`
                }
                <div class="min-w-0">
                    <div class="fw-bold small text-truncate">n/${escapeHtml(comm.name)}</div>
                    <div class="text-muted" style="font-size:0.74rem;">${comm.member_count ?? 0} üye &middot; ${comm.post_count ?? 0} gönderi</div>
                </div>
            </a>
            <button type="button" class="btn btn-sm ${comm.is_member ? 'btn-soft' : 'btn-primary'} rounded-pill px-3 fw-semibold flex-shrink-0" data-hc-join="${escapeHtml(comm.name)}" data-active="${comm.is_member ? '1' : '0'}">
                ${comm.is_member ? 'Ayrıl' : 'Katıl'}
            </button>
        </div>
        <p class="small text-muted mb-0">${escapeHtml(desc)}${comm.description && comm.description.length > 110 ? '...' : ''}</p>
    `;
}

async function openHoverForLink(link, target) {
    const el = ensureHoverCard();
    const key = target.kind === 'user' ? `u:${target.name.toLowerCase()}` : `n:${target.name}`;

    let data = cache.get(key);
    if (!data) {
        try {
            data = target.kind === 'user'
                ? await apiFetch(`/users/profile/${encodeURIComponent(target.name)}`)
                : await apiFetch(`/communities/${encodeURIComponent(target.name)}`);
            cache.set(key, data);
        } catch {
            return;
        }
    }

    if (activeTrigger !== link) return;
    el.innerHTML = target.kind === 'user' ? renderUserHoverHtml(data) : renderCommunityHoverHtml(data);
    el.classList.remove('d-none');
    positionCard(el, link);
}

function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
        activeTrigger = null;
        if (cardEl) cardEl.classList.add('d-none');
    }, 200);
}

export function initHoverCards() {
    if (window.__needitHoverCardsBound) return;
    if (!window.matchMedia || !window.matchMedia('(pointer: fine)').matches) return;
    window.__needitHoverCardsBound = true;

    document.addEventListener('mouseover', (e) => {
        const link = e.target.closest('a[href^="/u/"], a[href^="/n/"]');
        if (!link) return;
        const target = parseHoverTarget(link);
        if (!target) return;

        clearTimeout(hideTimer);
        if (activeTrigger === link && cardEl && !cardEl.classList.contains('d-none')) return;

        activeTrigger = link;
        clearTimeout(showTimer);
        showTimer = setTimeout(() => openHoverForLink(link, target), 380);
    });

    document.addEventListener('mouseout', (e) => {
        const link = e.target.closest('a[href^="/u/"], a[href^="/n/"]');
        if (!link || link !== activeTrigger) return;
        if (e.relatedTarget && (link.contains(e.relatedTarget) || cardEl?.contains(e.relatedTarget))) return;
        clearTimeout(showTimer);
        scheduleHide();
    });

    window.addEventListener('scroll', () => {
        if (cardEl && !cardEl.classList.contains('d-none')) {
            cardEl.classList.add('d-none');
            activeTrigger = null;
        }
    }, { passive: true });
}
