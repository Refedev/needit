import { apiFetch } from '../api.js';
import { initAuth, getCurrentUser, requireAuthOrRedirect } from '../state.js';
import { renderNavbar } from '../navbar.js';
import { initRealtime, openDmModal } from '../dm.js';
import { renderPostCard, attachPostListHandlers } from '../postCard.js';
import { escapeHtml, safeUrl } from '../sanitize.js';
import { showToast } from '../toast.js';

const params = new URLSearchParams(window.location.search);
let state = {
    page: 1,
    sort: 'hot',
    timeframe: 'all',
    feed: 'all',
    q: params.get('q') || '',
    hasMore: false,
    loading: false
};

async function loadCommunities() {
    const sidebarList = document.getElementById('sidebarCommunities');
    const trendingList = document.getElementById('trendingCommunities');
    const mobileChips = document.getElementById('mobileCommunityChips');

    try {
        const communities = await apiFetch('/communities?sort=popular&limit=12');

        if (sidebarList) {
            sidebarList.innerHTML = communities.slice(0, 8).map((c) => `
                <a href="community.html?name=${encodeURIComponent(c.name)}" class="list-group-item list-group-item-action border-0 rounded-3 d-flex justify-content-between align-items-center py-2">
                    <span class="d-flex align-items-center gap-2 text-truncate">
                        <span class="rounded-circle d-inline-block flex-shrink-0" style="width:10px;height:10px;background:${escapeHtml(c.banner_color)};"></span>
                        <span class="text-truncate small fw-medium">n/${escapeHtml(c.name)}</span>
                    </span>
                    <span class="badge bg-soft text-body-secondary rounded-pill">${c.member_count}</span>
                </a>
            `).join('');
        }

        if (mobileChips) {
            mobileChips.innerHTML = communities.slice(0, 8).map((c) => `
                <a href="community.html?name=${encodeURIComponent(c.name)}" class="btn btn-sm btn-soft rounded-pill text-nowrap">
                    n/${escapeHtml(c.name)}
                </a>
            `).join('');
        }

        if (trendingList) {
            trendingList.innerHTML = communities.slice(0, 5).map((c) => `
                <div class="d-flex align-items-center justify-content-between gap-2 py-2 border-bottom last-border-0">
                    <a href="community.html?name=${encodeURIComponent(c.name)}" class="text-decoration-none text-truncate d-flex align-items-center gap-2" style="color: var(--text-main);">
                        <span class="community-avatar" style="background:${escapeHtml(c.banner_color || '#4a76a8')};">${escapeHtml(c.name.charAt(0).toUpperCase())}</span>
                        <div class="text-truncate">
                            <div class="fw-semibold small text-truncate">n/${escapeHtml(c.name)}</div>
                            <div class="text-muted" style="font-size:0.75rem;">${c.member_count} üye &middot; ${c.post_count} gönderi</div>
                        </div>
                    </a>
                    <button type="button" class="btn btn-sm ${c.is_member ? 'btn-soft' : 'btn-primary'} rounded-pill px-2 py-0 flex-shrink-0" data-join-community="${escapeHtml(c.name)}">
                        ${c.is_member ? 'Ayrıl' : 'Katıl'}
                    </button>
                </div>
            `).join('');
        }
    } catch {
        if (sidebarList) sidebarList.innerHTML = '<div class="small text-muted p-2">Topluluklar yüklenemedi.</div>';
    }
}

async function loadPosts({ append = false } = {}) {
    const container = document.getElementById('postsContainer');
    const loadMoreBtn = document.getElementById('loadMoreBtn');
    if (!container || state.loading) return;

    state.loading = true;
    if (!append) {
        state.page = 1;
        container.innerHTML = `
            <div class="text-center text-muted py-5">
                <div class="spinner-border text-primary" role="status"></div>
                <p class="mt-2 mb-0">Gönderiler yükleniyor...</p>
            </div>`;
    }

    try {
        const qs = new URLSearchParams({
            page: String(state.page),
            limit: '15',
            sort: state.sort,
            timeframe: state.timeframe,
            feed: state.feed
        });
        if (state.q) qs.set('q', state.q);

        const data = await apiFetch(`/posts?${qs.toString()}`);
        const posts = data.posts || [];
        state.hasMore = Boolean(data.pagination?.hasMore);

        if (!append) {
            if (!posts.length) {
                container.innerHTML = `
                    <div class="card border-0 shadow-sm rounded-4 p-5 text-center text-muted">
                        <i class="bi bi-inbox fs-1 mb-2"></i>
                        <p class="mb-2">${state.feed === 'subscribed' ? 'Katıldığın topluluklarda henüz gönderi yok.' : 'Aradığın kriterlere uygun gönderi bulunamadı.'}</p>
                        <a href="create.html" class="btn btn-primary btn-sm rounded-pill mx-auto px-4">İlk Paylaşımı Yap</a>
                    </div>`;
            } else {
                container.innerHTML = posts.map(renderPostCard).join('');
            }
        } else {
            container.insertAdjacentHTML('beforeend', posts.map(renderPostCard).join(''));
        }

        if (loadMoreBtn) {
            loadMoreBtn.classList.toggle('d-none', !state.hasMore);
        }
    } catch (err) {
        if (!append) {
            container.innerHTML = `<div class="alert alert-danger rounded-4">${escapeHtml(err.message || 'Gönderiler yüklenirken hata oluştu.')}</div>`;
        } else {
            showToast('Daha fazla gönderi yüklenemedi.', 'danger');
        }
    } finally {
        state.loading = false;
    }
}

function renderComposerOrGuestBanner() {
    const user = getCurrentUser();
    const composerCard = document.getElementById('composerCard');
    const guestBanner = document.getElementById('guestBanner');
    const avatarImg = document.getElementById('indexAvatarImg');
    const avatarFallback = document.getElementById('indexAvatar');

    if (user) {
        composerCard?.classList.remove('d-none');
        guestBanner?.classList.add('d-none');
        const avatar = safeUrl(user.avatar_url);
        if (avatar && avatarImg) {
            avatarImg.src = avatar;
            avatarImg.classList.remove('d-none');
            avatarFallback?.classList.add('d-none');
        } else if (avatarFallback) {
            avatarFallback.textContent = user.username.charAt(0).toUpperCase();
        }
    } else {
        composerCard?.classList.add('d-none');
        guestBanner?.classList.remove('d-none');
    }
}

function bindFeedEvents() {
    attachPostListHandlers(document.getElementById('postsContainer'));

    document.getElementById('sortControls')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-sort]');
        if (!btn) return;
        state.sort = btn.dataset.sort;
        document.querySelectorAll('#sortControls [data-sort]').forEach((b) => {
            b.classList.toggle('active', b === btn);
        });
        document.getElementById('timeframeSelect')?.classList.toggle('d-none', state.sort !== 'top');
        loadPosts();
    });

    document.getElementById('timeframeSelect')?.addEventListener('change', (e) => {
        state.timeframe = e.target.value;
        loadPosts();
    });

    document.querySelectorAll('[data-feed-filter]').forEach((link) => {
        link.addEventListener('click', (e) => {
            e.preventDefault();
            const targetFeed = link.dataset.feedFilter;
            if (targetFeed === 'subscribed' && !requireAuthOrRedirect()) return;
            state.feed = targetFeed;
            document.querySelectorAll('[data-feed-filter]').forEach((el) => {
                el.classList.toggle('active', el.dataset.feedFilter === targetFeed);
            });
            loadPosts();
        });
    });

    document.getElementById('loadMoreBtn')?.addEventListener('click', () => {
        if (!state.hasMore || state.loading) return;
        state.page += 1;
        loadPosts({ append: true });
    });

    document.getElementById('sidebarDmLink')?.addEventListener('click', (e) => {
        e.preventDefault();
        openDmModal();
    });

    document.getElementById('mobileDmBtn')?.addEventListener('click', () => openDmModal());

    document.getElementById('openCreateCommunityBtn')?.addEventListener('click', () => {
        if (!requireAuthOrRedirect()) return;
        window.bootstrap.Modal.getOrCreateInstance(document.getElementById('createCommunityModal')).show();
    });

    document.getElementById('mobileCreateCommunityBtn')?.addEventListener('click', () => {
        if (!requireAuthOrRedirect()) return;
        window.bootstrap.Modal.getOrCreateInstance(document.getElementById('createCommunityModal')).show();
    });

    document.getElementById('createCommunityForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = document.getElementById('commName').value.trim().toLowerCase();
        const display_name = document.getElementById('commDisplayName').value.trim();
        const description = document.getElementById('commDescription').value.trim();
        const banner_color = document.getElementById('commColor').value;

        try {
            const created = await apiFetch('/communities', {
                method: 'POST',
                body: { name, display_name, description, banner_color }
            });
            window.bootstrap.Modal.getOrCreateInstance(document.getElementById('createCommunityModal')).hide();
            showToast(`n/${created.name} topluluğu oluşturuldu!`, 'success');
            window.location.href = `community.html?name=${encodeURIComponent(created.name)}`;
        } catch (err) {
            showToast(err.message || 'Topluluk oluşturulamadı.', 'danger');
        }
    });

    document.getElementById('trendingCommunities')?.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-join-community]');
        if (!btn) return;
        if (!requireAuthOrRedirect()) return;
        const name = btn.dataset.joinCommunity;
        try {
            const res = await apiFetch(`/communities/${encodeURIComponent(name)}/join`, { method: 'POST' });
            btn.textContent = res.joined ? 'Ayrıl' : 'Katıl';
            btn.className = `btn btn-sm ${res.joined ? 'btn-soft' : 'btn-primary'} rounded-pill px-2 py-0 flex-shrink-0`;
            loadCommunities();
        } catch (err) {
            showToast(err.message || 'İşlem başarısız.', 'danger');
        }
    });

    if (state.q) {
        const banner = document.getElementById('searchStatusBanner');
        const qText = document.getElementById('searchQueryText');
        if (banner && qText) {
            qText.textContent = state.q;
            banner.classList.remove('d-none');
        }
    }
}

(async () => {
    await initAuth();
    renderNavbar();
    initRealtime();
    renderComposerOrGuestBanner();
    bindFeedEvents();
    await Promise.all([loadCommunities(), loadPosts()]);
})();
