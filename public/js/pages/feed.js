import { apiFetch } from '../api.js';
import { initAuth, getCurrentUser, requireAuthOrRedirect } from '../state.js';
import { renderNavbar } from '../navbar.js';
import { initRealtime } from '../dm.js';
import { renderPostCard, attachPostListHandlers, renderSkeletonCards } from '../postCard.js';
import { escapeHtml, safeUrl } from '../sanitize.js';
import { showToast } from '../toast.js';
import { communityUrl } from '../routes.js';
import { initShortcuts, resetShortcutSelection } from '../shortcuts.js';
import { openDmModal } from '../dm.js';
import { renderRecentPostsWidget, clearRecentPosts } from '../recent.js';
import { confirmDialog } from '../confirm.js';

const customFeedMatch = window.location.pathname.match(/^\/m\/(\d+)/i);
const initialCustomFeedId = customFeedMatch ? Number(customFeedMatch[1]) : null;

let state = {
    page: 1,
    sort: 'hot',
    timeframe: 'all',
    feed: 'all',
    customFeed: initialCustomFeedId,
    nextCursor: null,
    viewMode: localStorage.getItem('needit_view_mode') || 'card',
    hasMore: false,
    loading: false
};

async function loadCustomFeeds() {
    const user = getCurrentUser();
    const section = document.getElementById('customFeedsSidebarSection');
    const list = document.getElementById('sidebarCustomFeeds');
    if (section) section.classList.toggle('d-none', !user);
    if (!user || !list) return;

    try {
        const feeds = await apiFetch('/feeds');
        if (!feeds.length) {
            list.innerHTML = '<div class="small text-muted p-2">Henüz özel akış yok.</div>';
            return;
        }
        list.innerHTML = feeds.map((f) => `
            <a href="/m/${f.id}" class="list-group-item list-group-item-action border-0 rounded-3 d-flex justify-content-between align-items-center py-2 ${Number(state.customFeed) === Number(f.id) ? 'active' : ''}">
                <span class="text-truncate small fw-medium"><i class="bi bi-collection me-2"></i>${escapeHtml(f.name)}</span>
                <span class="badge bg-soft text-body-secondary rounded-pill">${f.communities?.length || 0}</span>
            </a>
        `).join('');
    } catch {
        list.innerHTML = '<div class="small text-muted p-2">Özel akışlar yüklenemedi.</div>';
    }
}

async function loadActiveCustomFeedBanner() {
    const banner = document.getElementById('activeCustomFeedBanner');
    if (!banner || !state.customFeed) {
        banner?.classList.add('d-none');
        return;
    }
    try {
        const feed = await apiFetch(`/feeds/${state.customFeed}`);
        document.getElementById('activeCustomFeedName').textContent = feed.name;
        document.getElementById('activeCustomFeedDesc').textContent = feed.description || `${feed.communities?.length || 0} topluluk`;
        const delBtn = document.getElementById('deleteActiveFeedBtn');
        const me = getCurrentUser();
        if (delBtn) delBtn.classList.toggle('d-none', !me || Number(me.id) !== Number(feed.user_id));
        banner.classList.remove('d-none');
    } catch {
        banner.classList.add('d-none');
    }
}

async function loadCommunities() {
    const sidebarList = document.getElementById('sidebarCommunities');
    const trendingList = document.getElementById('trendingCommunities');
    const mobileChips = document.getElementById('mobileCommunityChips');

    try {
        const communities = await apiFetch('/communities?sort=popular&limit=12');

        if (sidebarList) {
            sidebarList.innerHTML = communities.slice(0, 8).map((c) => `
                <a href="${communityUrl(c.name)}" class="list-group-item list-group-item-action border-0 rounded-3 d-flex justify-content-between align-items-center py-2">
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
                <a href="${communityUrl(c.name)}" class="btn btn-sm btn-soft rounded-pill text-nowrap">
                    n/${escapeHtml(c.name)}
                </a>
            `).join('');
        }

        if (trendingList) {
            trendingList.innerHTML = communities.slice(0, 5).map((c) => `
                <div class="d-flex align-items-center justify-content-between gap-2 py-2 border-bottom last-border-0">
                    <a href="${communityUrl(c.name)}" class="text-decoration-none text-truncate d-flex align-items-center gap-2" style="color: var(--text-main);">
                        ${safeUrl(c.icon_url)
                            ? `<img src="${escapeHtml(safeUrl(c.icon_url))}" class="community-avatar object-fit-cover" alt="">`
                            : `<span class="community-avatar" style="background:${escapeHtml(c.banner_color || '#4a76a8')};">${escapeHtml(c.name.charAt(0).toUpperCase())}</span>`
                        }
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

        const feedCheckHost = document.getElementById('customFeedCommChecklist');
        if (feedCheckHost) {
            feedCheckHost.innerHTML = communities.map((c) => `
                <label class="d-flex align-items-center gap-2 py-1 px-1 small" style="cursor:pointer;">
                    <input type="checkbox" class="form-check-input mt-0 custom-feed-comm-cb" value="${c.id}">
                    <span>n/${escapeHtml(c.name)} — <span class="text-muted">${escapeHtml(c.display_name)}</span></span>
                </label>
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
        state.nextCursor = null;
        resetShortcutSelection();
        container.innerHTML = renderSkeletonCards(3);
    }

    try {
        const qs = new URLSearchParams({
            page: String(state.page),
            limit: '15',
            sort: state.sort,
            timeframe: state.timeframe,
            feed: state.feed
        });
        if (state.customFeed) qs.set('customFeed', String(state.customFeed));
        if (append && state.sort === 'new' && state.nextCursor) {
            qs.set('cursor', state.nextCursor);
        }

        const data = await apiFetch(`/posts?${qs.toString()}`);
        const posts = data.posts || [];
        state.hasMore = Boolean(data.pagination?.hasMore);
        state.nextCursor = data.pagination?.nextCursor || null;

        const renderOpts = { viewMode: state.viewMode };
        if (!append) {
            if (!posts.length) {
                container.innerHTML = `
                    <div class="card rounded-4 p-5 text-center text-muted">
                        <div class="empty-state-icon"><i class="bi bi-inbox" aria-hidden="true"></i></div>
                        <p class="mb-3 fw-medium">${state.feed === 'subscribed' ? 'Katıldığın topluluklarda henüz gönderi yok.' : 'Henüz gönderi bulunamadı.'}</p>
                        <a href="/submit" class="btn btn-primary btn-sm rounded-pill mx-auto px-4 fw-semibold">İlk Paylaşımı Yap</a>
                    </div>`;
            } else {
                container.innerHTML = posts.map((p) => renderPostCard(p, renderOpts)).join('');
            }
        } else {
            container.insertAdjacentHTML('beforeend', posts.map((p) => renderPostCard(p, renderOpts)).join(''));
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

function setupInfiniteScroll() {
    const sentinel = document.getElementById('feedSentinel');
    if (!sentinel || typeof window.IntersectionObserver === 'undefined') return;
    const observer = new window.IntersectionObserver((entries) => {
        if (entries[0].isIntersecting && state.hasMore && !state.loading) {
            state.page += 1;
            loadPosts({ append: true });
        }
    }, { rootMargin: '250px' });
    observer.observe(sentinel);
}

function bindFeedEvents() {
    attachPostListHandlers(document.getElementById('postsContainer'), {
        onChanged: () => loadPosts()
    });

    const viewModePills = document.getElementById('viewModePills');
    if (viewModePills) {
        const syncViewBtns = () => {
            viewModePills.querySelectorAll('[data-view-mode]').forEach((b) => {
                b.classList.toggle('active', b.dataset.viewMode === state.viewMode);
            });
        };
        syncViewBtns();
        viewModePills.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-view-mode]');
            if (!btn) return;
            state.viewMode = btn.dataset.viewMode;
            localStorage.setItem('needit_view_mode', state.viewMode);
            syncViewBtns();
            loadPosts();
        });
    }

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
            state.customFeed = null;
            document.getElementById('activeCustomFeedBanner')?.classList.add('d-none');
            if (window.location.pathname.startsWith('/m/')) {
                window.history.replaceState({}, '', '/');
            }
            document.querySelectorAll('[data-feed-filter]').forEach((el) => {
                el.classList.toggle('active', el.dataset.feedFilter === targetFeed);
            });
            loadCustomFeeds();
            loadPosts();
        });
    });

    document.getElementById('openCreateFeedBtn')?.addEventListener('click', () => {
        if (!requireAuthOrRedirect()) return;
        window.bootstrap.Modal.getOrCreateInstance(document.getElementById('createFeedModal')).show();
    });

    document.getElementById('createFeedForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = document.getElementById('customFeedName').value.trim();
        const description = document.getElementById('customFeedDesc').value.trim();
        const is_public = Boolean(document.getElementById('customFeedPublic')?.checked);
        const community_ids = Array.from(document.querySelectorAll('.custom-feed-comm-cb:checked')).map((el) => Number(el.value));
        try {
            const created = await apiFetch('/feeds', {
                method: 'POST',
                body: { name, description, is_public, community_ids }
            });
            window.bootstrap.Modal.getOrCreateInstance(document.getElementById('createFeedModal')).hide();
            showToast('Özel akış oluşturuldu.', 'success');
            window.location.href = `/m/${created.id}`;
        } catch (err) {
            showToast(err.message || 'Özel akış oluşturulamadı.', 'danger');
        }
    });

    document.getElementById('deleteActiveFeedBtn')?.addEventListener('click', async () => {
        if (!state.customFeed) return;
        const confirmed = await confirmDialog({
            title: 'Özel Akışı Sil',
            message: 'Bu özel akışı silmek istediğinize emin misiniz?',
            confirmLabel: 'Sil',
            variant: 'danger'
        });
        if (!confirmed) return;
        try {
            await apiFetch(`/feeds/${state.customFeed}`, { method: 'DELETE' });
            window.location.href = '/';
        } catch (err) {
            showToast(err.message || 'Özel akış silinemedi.', 'danger');
        }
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
            window.location.href = communityUrl(created.name);
        } catch (err) {
            showToast(err.message || 'Topluluk oluşturulamadı.', 'danger');
        }
    });

    document.getElementById('trendingCommunities')?.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-join-community]');
        if (!btn) return;
        if (!requireAuthOrRedirect()) return;
        const name = btn.dataset.joinCommunity;
        const wasJoined = btn.classList.contains('btn-soft');
        const nextJoined = !wasJoined;
        btn.textContent = nextJoined ? 'Ayrıl' : 'Katıl';
        btn.className = `btn btn-sm ${nextJoined ? 'btn-soft' : 'btn-primary'} rounded-pill px-2 py-0 flex-shrink-0`;
        try {
            const res = await apiFetch(`/communities/${encodeURIComponent(name)}/join`, { method: 'POST' });
            btn.textContent = res.joined ? 'Ayrıl' : 'Katıl';
            btn.className = `btn btn-sm ${res.joined ? 'btn-soft' : 'btn-primary'} rounded-pill px-2 py-0 flex-shrink-0`;
            loadCommunities();
        } catch (err) {
            btn.textContent = wasJoined ? 'Ayrıl' : 'Katıl';
            btn.className = `btn btn-sm ${wasJoined ? 'btn-soft' : 'btn-primary'} rounded-pill px-2 py-0 flex-shrink-0`;
            showToast(err.message || 'İşlem başarısız.', 'danger');
        }
    });

    document.getElementById('clearRecentPostsBtn')?.addEventListener('click', () => {
        clearRecentPosts();
        renderRecentPostsWidget();
    });

    renderRecentPostsWidget();
    setupInfiniteScroll();
    initShortcuts({ containerId: 'postsContainer' });
}

(async () => {
    await initAuth();
    renderNavbar();
    initRealtime();
    renderComposerOrGuestBanner();
    bindFeedEvents();
    await Promise.all([loadCommunities(), loadCustomFeeds(), loadActiveCustomFeedBanner(), loadPosts()]);
})();
