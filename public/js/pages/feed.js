import { apiFetch } from '../api.js';
import { initAuth, getCurrentUser, refreshCurrentUser, requireAuthOrRedirect } from '../state.js';
import { renderNavbar } from '../navbar.js';
import { initRealtime, openDmModal, onSocketEvent } from '../dm.js';
import { renderPostCard, attachPostListHandlers, renderSkeletonCards } from '../postCard.js';
import { escapeHtml, safeUrl } from '../sanitize.js';
import { showToast } from '../toast.js';
import { communityUrl, profileUrl, postUrl } from '../routes.js';
import { initShortcuts, resetShortcutSelection } from '../shortcuts.js';
import { renderRecentPostsWidget, clearRecentPosts } from '../recent.js';
import { confirmDialog } from '../confirm.js';

let pendingNewPosts = 0;

const customFeedMatch = window.location.pathname.match(/^\/m\/(\d+)/i);
const initialCustomFeedId = customFeedMatch ? Number(customFeedMatch[1]) : null;

let state = {
    page: 1,
    sort: 'hot',
    timeframe: 'all',
    feed: 'all',
    type: 'all',
    quickFilter: 'all',
    customFeed: initialCustomFeedId,
    nextCursor: null,
    viewMode: localStorage.getItem('needit_view_mode') || 'card',
    hasMore: false,
    loading: false
};

const QUICK_FILTER_META = {
    all: { label: 'Akış', icon: 'bi-stars' },
    poll: { label: 'Anketler', icon: 'bi-bar-chart-line' },
    media: { label: 'Görsel & Medya', icon: 'bi-image' },
    link: { label: 'Bağlantılar', icon: 'bi-link-45deg' },
    saved: { label: 'Kaydedilenler', icon: 'bi-bookmark' }
};

function renderLeftPersonalCard() {
    const user = getCurrentUser();
    const card = document.getElementById('leftPersonalCard');
    if (!card) return;
    card.classList.toggle('d-none', !user);
    if (!user) return;

    const link = document.getElementById('leftProfileLink');
    const nameEl = document.getElementById('leftProfileUsername');
    const karmaEl = document.getElementById('leftProfileKarma');
    const coinsEl = document.getElementById('leftProfileCoins');
    const streakEl = document.getElementById('leftProfileStreak');
    const streakWrap = document.getElementById('leftProfileStreakWrap');
    const streakBanner = document.getElementById('leftStreakBanner');
    const imgEl = document.getElementById('leftProfileAvatarImg');
    const fallbackEl = document.getElementById('leftProfileAvatarFallback');

    const streakCur = Math.max(0, Number(user.streak_current ?? user.streak?.current ?? 0));
    const streakLongest = Math.max(0, Number(user.streak_longest ?? user.streak?.longest ?? 0));
    const streakActiveToday = Boolean(user.streak_active_today ?? user.streak?.active_today ?? false);

    if (link) link.href = profileUrl(user.username);
    if (nameEl) nameEl.textContent = `u/${user.username}`;
    if (karmaEl) karmaEl.textContent = String(user.karma ?? 0);
    if (coinsEl) coinsEl.textContent = String(user.coins ?? 0);
    if (streakEl) streakEl.textContent = String(streakCur);
    streakWrap?.classList.toggle('is-active', streakActiveToday || streakCur > 0);

    if (streakBanner) {
        streakBanner.classList.remove('d-none');
        streakBanner.classList.toggle('is-active', streakActiveToday);
        if (streakActiveToday) {
            const bestPart = streakLongest > streakCur ? ` · En iyi ${streakLongest}g` : '';
            streakBanner.innerHTML = `<i class="bi bi-fire" aria-hidden="true"></i><span class="min-w-0 text-truncate">${streakCur} günlük seri · Bugün aktif${bestPart}</span>`;
        } else {
            const promptText = streakCur > 0 ? `${streakCur} günlük serini koru` : 'Günlük serini başlat';
            streakBanner.innerHTML = `
                <span class="d-inline-flex align-items-center gap-1 min-w-0 text-truncate">
                    <i class="bi bi-fire" aria-hidden="true"></i>
                    <span>${promptText}</span>
                </span>
                <button type="button" class="btn btn-sm btn-soft rounded-pill px-2 py-0 left-streak-btn" id="dailyStreakCheckinBtn">İşaretle</button>`;
        }
    }

    const avatar = safeUrl(user.avatar_url);
    if (avatar && imgEl) {
        imgEl.src = avatar;
        imgEl.classList.remove('d-none');
        fallbackEl?.classList.add('d-none');
    } else {
        imgEl?.classList.add('d-none');
        if (fallbackEl) {
            fallbackEl.textContent = user.username.charAt(0).toUpperCase();
            fallbackEl.classList.remove('d-none');
        }
    }
}

async function loadCustomFeeds() {
    const user = getCurrentUser();
    const list = document.getElementById('sidebarCustomFeeds');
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
    const trendingList = document.getElementById('trendingCommunities');
    const mobileChips = document.getElementById('mobileCommunityChips');
    const joinedList = document.getElementById('joinedCommunitiesList');
    const joinedCountEl = document.getElementById('joinedCommunitiesCount');

    try {
        const communities = await apiFetch('/communities?sort=popular&limit=30');

        if (mobileChips) {
            mobileChips.innerHTML = communities.slice(0, 10).map((c) => `
                <a href="${communityUrl(c.name)}" class="mobile-comm-chip">
                    <span class="mobile-comm-dot" style="background:${escapeHtml(c.banner_color || '#ea4c14')};"></span>
                    <span>n/${escapeHtml(c.name)}</span>
                </a>
            `).join('');
        }

        if (joinedList) {
            const joined = communities.filter((c) => Boolean(c.is_member));
            if (joinedCountEl) joinedCountEl.textContent = String(joined.length);
            if (!joined.length) {
                joinedList.innerHTML = '<div class="small text-muted px-2 py-1">Henüz topluluk seçmedin. <a href="/welcome?step=communities" class="fw-semibold text-decoration-none">Seç</a></div>';
            } else {
                const renderJoinedItem = (c, extra = false) => `
                    <a href="${communityUrl(c.name)}" class="left-joined-item ${extra ? 'left-joined-extra d-none' : ''}">
                        <span class="left-joined-dot" style="background:${escapeHtml(c.banner_color || '#4a76a8')};"></span>
                        <span class="text-truncate flex-grow-1">n/${escapeHtml(c.name)}</span>
                        <span class="text-muted small">${c.member_count}</span>
                    </a>`;
                const itemsHtml = joined.map((c, idx) => renderJoinedItem(c, idx >= 6)).join('');
                const moreBtn = joined.length > 6
                    ? `<button type="button" class="left-joined-more-btn" data-action="toggle-all-joined">+${joined.length - 6} topluluk daha</button>`
                    : '';
                joinedList.innerHTML = `${itemsHtml}${moreBtn}`;
            }
        }

        if (trendingList) {
            trendingList.innerHTML = communities.slice(0, 8).map((c) => `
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
        if (trendingList) trendingList.innerHTML = '<div class="small text-muted py-2">Topluluklar yüklenemedi.</div>';
    }
}

async function loadHotDiscussions() {
    const card = document.getElementById('hotDiscussionsCard');
    const list = document.getElementById('hotDiscussionsList');
    if (!card || !list) return;

    try {
        const items = await apiFetch('/posts/discussions?limit=4');
        if (!Array.isArray(items) || !items.length) {
            card.classList.add('d-none');
            return;
        }
        card.classList.remove('d-none');
        list.innerHTML = items.map((item) => `
            <a href="${postUrl(item)}" class="left-discussion-item">
                <div class="left-discussion-title">${escapeHtml(item.title || 'Başlıksız Gönderi')}</div>
                <div class="left-discussion-meta">
                    ${item.community_name
                        ? `<span class="left-discussion-comm"><span class="left-joined-dot" style="background:${escapeHtml(item.community_banner_color || '#4a76a8')};"></span><span>n/${escapeHtml(item.community_name)}</span></span>`
                        : '<span class="left-discussion-comm">Genel</span>'
                    }
                    <span class="left-discussion-comments"><i class="bi bi-chat-left-text" aria-hidden="true"></i>${Number(item.comment_count || 0)}</span>
                </div>
            </a>
        `).join('');
    } catch {
        card.classList.add('d-none');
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
        if (state.type && state.type !== 'all') qs.set('type', state.type);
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
                const emptyTextMap = {
                    saved: 'Henüz kaydettiğin bir gönderi yok.',
                    subscribed: 'Katıldığın topluluklarda henüz gönderi yok.'
                };
                const typeEmptyMap = {
                    poll: 'Henüz anket gönderisi yok.',
                    media: 'Henüz görsel veya video gönderisi yok.',
                    link: 'Henüz bağlantılı gönderi yok.'
                };
                const emptyMsg = emptyTextMap[state.feed] || typeEmptyMap[state.type] || 'Henüz gönderi bulunamadı.';
                container.innerHTML = `
                    <div class="card rounded-4 p-5 text-center text-muted">
                        <div class="empty-state-icon"><i class="bi bi-inbox" aria-hidden="true"></i></div>
                        <p class="mb-3 fw-medium">${emptyMsg}</p>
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

    const applyQuickFilter = (key, { reload = true } = {}) => {
        if (key === 'saved' && !requireAuthOrRedirect()) return;
        state.quickFilter = key;
        state.customFeed = null;
        document.getElementById('activeCustomFeedBanner')?.classList.add('d-none');
        if (window.location.pathname.startsWith('/m/')) {
            window.history.replaceState({}, '', '/');
        }
        if (key === 'saved') {
            state.feed = 'saved';
            state.type = 'all';
        } else {
            state.feed = 'all';
            state.type = key;
        }
        document.querySelectorAll('#quickFilterList [data-quick-filter]').forEach((btn) => {
            const active = btn.dataset.quickFilter === key;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        const meta = QUICK_FILTER_META[key] || QUICK_FILTER_META.all;
        const labelEl = document.getElementById('activeFeedLabel');
        if (labelEl) {
            labelEl.innerHTML = `<i class="bi ${meta.icon} text-primary me-1" aria-hidden="true"></i><span>${escapeHtml(meta.label)}</span>`;
        }
        document.getElementById('resetQuickFilterBtn')?.classList.toggle('d-none', key === 'all');
        if (reload) {
            loadCustomFeeds();
            loadPosts();
        }
    };

    document.getElementById('quickFilterList')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-quick-filter]');
        if (!btn) return;
        applyQuickFilter(btn.dataset.quickFilter);
    });

    document.getElementById('resetQuickFilterBtn')?.addEventListener('click', () => {
        applyQuickFilter('all');
    });

    document.getElementById('leftPersonalCard')?.addEventListener('click', async (e) => {
        const btn = e.target.closest('#dailyStreakCheckinBtn');
        if (!btn) return;
        if (!requireAuthOrRedirect()) return;
        btn.disabled = true;
        try {
            const res = await apiFetch('/users/me/streak/checkin', { method: 'POST' });
            await refreshCurrentUser();
            renderLeftPersonalCard();
            const days = Number(res?.streak?.current || 1);
            showToast(`Günlük serin güncellendi! (${days} gün)`, 'success');
        } catch (err) {
            btn.disabled = false;
            showToast(err.message || 'Günlük seri güncellenemedi.', 'danger');
        }
    });

    document.getElementById('joinedCommunitiesList')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action="toggle-all-joined"]');
        if (!btn) return;
        const extras = document.querySelectorAll('#joinedCommunitiesList .left-joined-extra');
        const expanded = btn.dataset.expanded === '1';
        extras.forEach((el) => el.classList.toggle('d-none', expanded));
        btn.dataset.expanded = expanded ? '0' : '1';
        btn.textContent = expanded ? `+${extras.length} topluluk daha` : 'Daha az göster';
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

    document.getElementById('liveNewPostsBtn')?.addEventListener('click', () => {
        pendingNewPosts = 0;
        document.getElementById('liveNewPostsBtn')?.classList.add('d-none');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        void loadPosts();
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
    renderNavbar();
    renderComposerOrGuestBanner();
    renderLeftPersonalCard();
    bindFeedEvents();

    onSocketEvent('new_post', (data) => {
        const me = getCurrentUser();
        if (data && me && Number(data.user_id) === Number(me.id)) return;
        pendingNewPosts += 1;
        const btn = document.getElementById('liveNewPostsBtn');
        const txt = document.getElementById('liveNewPostsText');
        if (btn && txt) {
            txt.textContent = pendingNewPosts === 1
                ? '1 yeni gönderi paylaşıldı — Akışı yenile'
                : `${pendingNewPosts} yeni gönderi — Akışı yenile`;
            btn.classList.remove('d-none');
        }
    });

    const authPromise = initAuth();
    const initialPublicLoads = Promise.all([loadCommunities(), loadPosts(), loadHotDiscussions()]);

    await authPromise;
    renderNavbar();
    initRealtime();
    renderComposerOrGuestBanner();
    renderLeftPersonalCard();
    await Promise.all([initialPublicLoads, loadCustomFeeds(), loadActiveCustomFeedBanner()]);
})();
