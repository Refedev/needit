import { apiFetch } from '../api.js';
import { initAuth, requireAuthOrRedirect } from '../state.js';
import { renderNavbar } from '../navbar.js';
import { initRealtime } from '../dm.js';
import { renderPostCard, attachPostListHandlers, renderSkeletonCards } from '../postCard.js';
import { escapeHtml, safeUrl } from '../sanitize.js';
import { communityUrl, profileUrl } from '../routes.js';
import { showToast } from '../toast.js';
import { openCreateCommunityModal, slugifyCommunityName } from '../createCommunityModal.js';

const params = new URLSearchParams(window.location.search);
let state = {
    q: params.get('q') || '',
    tab: 'posts',
    sort: params.get('sort') || 'hot',
    type: params.get('type') || 'all',
    timeframe: params.get('timeframe') || 'all',
    community: (params.get('community') || '').replace(/^n\//i, '').trim(),
    flair: params.get('flair') || ''
};

function syncSearchUrl() {
    const qs = new URLSearchParams();
    if (state.q) qs.set('q', state.q);
    if (state.sort && state.sort !== 'hot') qs.set('sort', state.sort);
    if (state.type && state.type !== 'all') qs.set('type', state.type);
    if (state.timeframe && state.timeframe !== 'all') qs.set('timeframe', state.timeframe);
    if (state.community) qs.set('community', state.community);
    if (state.flair) qs.set('flair', state.flair);
    const nextUrl = qs.toString() ? `/search?${qs.toString()}` : '/search';
    window.history.replaceState({}, '', nextUrl);
}

async function runSearch() {
    const container = document.getElementById('searchResultsContainer');
    const sortEl = document.getElementById('searchSortSelect');
    const filtersRow = document.getElementById('searchFiltersRow');
    if (sortEl) sortEl.classList.toggle('d-none', state.tab !== 'posts');
    if (filtersRow) filtersRow.classList.toggle('d-none', state.tab !== 'posts');

    container.innerHTML = renderSkeletonCards(2);

    try {
        if (state.tab === 'posts') {
            const qs = new URLSearchParams({ sort: state.sort, timeframe: state.timeframe, type: state.type, limit: '25' });
            if (state.q) qs.set('q', state.q);
            if (state.community) qs.set('community', state.community.toLowerCase());
            if (state.flair) qs.set('flair', state.flair);
            const data = await apiFetch(`/posts?${qs.toString()}`);
            const posts = data.posts || [];
            container.innerHTML = posts.length
                ? posts.map((p) => renderPostCard(p)).join('')
                : '<div class="card rounded-4 p-5 text-center text-muted"><div class="empty-state-icon"><i class="bi bi-search" aria-hidden="true"></i></div><p class="mb-0 fw-medium">Aramanızla eşleşen gönderi bulunamadı.</p></div>';
            return;
        }

        if (state.tab === 'communities') {
            const qs = new URLSearchParams({ limit: '30' });
            if (state.q) qs.set('q', state.q);
            const comms = await apiFetch(`/communities?${qs.toString()}`);
            if (!comms.length) {
                const suggestedSlug = slugifyCommunityName(state.q);
                const btnLabel = suggestedSlug
                    ? `n/${escapeHtml(suggestedSlug)} topluluğunu oluştur`
                    : 'Yeni Topluluk Oluştur';
                container.innerHTML = `
                    <div class="card rounded-4 p-5 text-center text-muted">
                        <div class="empty-state-icon"><i class="bi bi-compass" aria-hidden="true"></i></div>
                        <p class="mb-3 fw-medium">Topluluk bulunamadı.</p>
                        <div>
                            <button type="button" class="btn btn-primary btn-sm rounded-pill px-4 fw-semibold" data-create-comm-from-search>
                                <i class="bi bi-plus-lg me-1" aria-hidden="true"></i>${btnLabel}
                            </button>
                        </div>
                    </div>`;
                return;
            }
            container.innerHTML = comms.map((c) => `
                <div class="card rounded-4 mb-2">
                    <div class="card-body d-flex justify-content-between align-items-center gap-3">
                        <a href="${communityUrl(c.name)}" class="text-decoration-none d-flex align-items-center gap-3 min-w-0" style="color:var(--text-main);">
                            <span class="community-avatar flex-shrink-0" style="width:42px;height:42px;font-size:1rem;background:${escapeHtml(c.banner_color || '#4a76a8')};">${escapeHtml(c.name.charAt(0).toUpperCase())}</span>
                            <div class="min-w-0">
                                <div class="fw-bold">n/${escapeHtml(c.name)} &middot; <span class="fw-normal text-muted">${escapeHtml(c.display_name)}</span></div>
                                <div class="small text-muted text-truncate">${escapeHtml(c.description || '')}</div>
                                <div class="text-muted" style="font-size:0.75rem;">${c.member_count} üye &middot; ${c.post_count} gönderi</div>
                            </div>
                        </a>
                        <button type="button" class="btn btn-sm ${c.is_member ? 'btn-soft' : 'btn-primary'} rounded-pill px-3 flex-shrink-0" data-join-comm="${escapeHtml(c.name)}">
                            ${c.is_member ? 'Ayrıl' : 'Katıl'}
                        </button>
                    </div>
                </div>
            `).join('');
            return;
        }

        const qs = new URLSearchParams({ limit: '30' });
        if (state.q) qs.set('q', state.q);
        const users = await apiFetch(`/users/search?${qs.toString()}`);
        if (!users.length) {
            container.innerHTML = '<div class="card rounded-4 p-5 text-center text-muted"><div class="empty-state-icon"><i class="bi bi-people" aria-hidden="true"></i></div><p class="mb-0 fw-medium">Kullanıcı bulunamadı.</p></div>';
            return;
        }
        container.innerHTML = users.map((u) => {
            const avatar = safeUrl(u.avatar_url);
            return `
            <div class="card rounded-4 mb-2">
                <div class="card-body d-flex justify-content-between align-items-center gap-3">
                    <a href="${profileUrl(u.username)}" class="text-decoration-none d-flex align-items-center gap-3 min-w-0" style="color:var(--text-main);">
                        ${avatar
                            ? `<img src="${escapeHtml(avatar)}" class="rounded-circle object-fit-cover flex-shrink-0" style="width:42px;height:42px;" alt="">`
                            : `<div class="post-avatar mb-0 flex-shrink-0" style="width:42px;height:42px;">${escapeHtml(u.username.charAt(0).toUpperCase())}</div>`
                        }
                        <div class="min-w-0">
                            <div class="fw-bold">u/${escapeHtml(u.username)} <span class="karma-pill ms-1">${u.karma} Karma</span></div>
                            <div class="small text-muted text-truncate">${escapeHtml(u.bio || '')}</div>
                        </div>
                    </a>
                    <button type="button" class="btn btn-sm ${u.is_following ? 'btn-soft' : 'btn-primary'} rounded-pill px-3 flex-shrink-0" data-follow-user="${escapeHtml(u.username)}">
                        ${u.is_following ? 'Takip Ediliyor' : 'Takip Et'}
                    </button>
                </div>
            </div>`;
        }).join('');
    } catch (err) {
        container.innerHTML = `<div class="alert alert-danger rounded-4">${escapeHtml(err.message || 'Arama yapılamadı.')}</div>`;
    }
}

(async () => {
    await initAuth();
    renderNavbar();
    initRealtime();

    const input = document.getElementById('pageSearchInput');
    if (input) input.value = state.q;
    const typeEl = document.getElementById('searchTypeSelect');
    const timeEl = document.getElementById('searchTimeSelect');
    const commEl = document.getElementById('searchCommInput');
    const flairEl = document.getElementById('searchFlairInput');
    const sortSelect = document.getElementById('searchSortSelect');
    if (sortSelect) sortSelect.value = state.sort;
    if (typeEl) typeEl.value = state.type;
    if (timeEl) timeEl.value = state.timeframe;
    if (commEl) commEl.value = state.community;
    if (flairEl) flairEl.value = state.flair;

    const resultsContainer = document.getElementById('searchResultsContainer');
    attachPostListHandlers(resultsContainer);

    resultsContainer?.addEventListener('click', async (e) => {
        if (e.target.closest('[data-create-comm-from-search]')) {
            openCreateCommunityModal({
                initialDisplayName: state.q.trim(),
                initialName: slugifyCommunityName(state.q)
            });
            return;
        }

        const joinBtn = e.target.closest('[data-join-comm]');
        if (joinBtn) {
            if (!requireAuthOrRedirect()) return;
            const name = joinBtn.dataset.joinComm;
            try {
                const res = await apiFetch(`/communities/${encodeURIComponent(name)}/join`, { method: 'POST' });
                joinBtn.textContent = res.joined ? 'Ayrıl' : 'Katıl';
                joinBtn.className = `btn btn-sm ${res.joined ? 'btn-soft' : 'btn-primary'} rounded-pill px-3 flex-shrink-0`;
            } catch (err) {
                showToast(err.message, 'danger');
            }
            return;
        }

        const followBtn = e.target.closest('[data-follow-user]');
        if (followBtn) {
            if (!requireAuthOrRedirect()) return;
            const uname = followBtn.dataset.followUser;
            try {
                const res = await apiFetch(`/users/profile/${encodeURIComponent(uname)}/follow`, { method: 'POST' });
                followBtn.textContent = res.following ? 'Takip Ediliyor' : 'Takip Et';
                followBtn.className = `btn btn-sm ${res.following ? 'btn-soft' : 'btn-primary'} rounded-pill px-3 flex-shrink-0`;
            } catch (err) {
                showToast(err.message, 'danger');
            }
        }
    });

    document.getElementById('pageSearchForm')?.addEventListener('submit', (e) => {
        e.preventDefault();
        state.q = input.value.trim();
        state.community = (commEl?.value || '').replace(/^n\//i, '').trim();
        state.flair = (flairEl?.value || '').trim();
        syncSearchUrl();
        runSearch();
    });

    document.getElementById('searchTabs')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-search-tab]');
        if (!btn) return;
        state.tab = btn.dataset.searchTab;
        document.querySelectorAll('[data-search-tab]').forEach((b) => b.classList.toggle('active', b === btn));
        runSearch();
    });

    document.getElementById('searchSortSelect')?.addEventListener('change', (e) => {
        state.sort = e.target.value;
        syncSearchUrl();
        runSearch();
    });

    typeEl?.addEventListener('change', (e) => {
        state.type = e.target.value;
        syncSearchUrl();
        runSearch();
    });

    timeEl?.addEventListener('change', (e) => {
        state.timeframe = e.target.value;
        syncSearchUrl();
        runSearch();
    });

    await runSearch();
})();
