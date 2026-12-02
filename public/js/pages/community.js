import { apiFetch } from '../api.js';
import { initAuth, requireAuthOrRedirect } from '../state.js';
import { renderNavbar } from '../navbar.js';
import { initRealtime } from '../dm.js';
import { renderPostCard, attachPostListHandlers } from '../postCard.js';
import { escapeHtml } from '../sanitize.js';
import { showToast } from '../toast.js';

const params = new URLSearchParams(window.location.search);
const communityName = (params.get('name') || 'genel').toLowerCase();

let state = {
    page: 1,
    sort: 'hot',
    hasMore: false,
    loading: false,
    community: null
};

async function loadCommunityHeader() {
    try {
        const c = await apiFetch(`/communities/${encodeURIComponent(communityName)}`);
        state.community = c;

        document.title = `Needit - n/${c.name}`;
        document.getElementById('commBanner').style.backgroundColor = c.banner_color || '#4a76a8';
        document.getElementById('commDisplayName').textContent = c.display_name;
        document.getElementById('commSlug').textContent = `n/${c.name}`;
        document.getElementById('commDesc').textContent = c.description || 'Bu topluluk için henüz bir açıklama eklenmemiş.';
        document.getElementById('commStats').textContent = `${c.member_count} üye · ${c.post_count} gönderi`;
        document.getElementById('createInCommBtn').href = `create.html?community=${c.id}`;

        const joinBtn = document.getElementById('joinCommunityBtn');
        joinBtn.textContent = c.is_member ? 'Üyesin (Ayrıl)' : 'Topluluğa Katıl';
        joinBtn.className = `btn rounded-pill px-4 fw-semibold ${c.is_member ? 'btn-soft' : 'btn-primary'}`;
    } catch {
        document.getElementById('communityMain').innerHTML = `
            <div class="alert alert-danger rounded-4">Topluluk bulunamadı. <a href="index.html">Ana sayfaya dön</a></div>
        `;
    }
}

async function loadCommunityPosts({ append = false } = {}) {
    const container = document.getElementById('communityPostsContainer');
    const loadMoreBtn = document.getElementById('loadMoreBtn');
    if (!container || state.loading) return;

    state.loading = true;
    if (!append) {
        state.page = 1;
        container.innerHTML = '<div class="text-center py-5"><div class="spinner-border text-primary"></div></div>';
    }

    try {
        const qs = new URLSearchParams({
            community: communityName,
            sort: state.sort,
            page: String(state.page),
            limit: '15'
        });
        const data = await apiFetch(`/posts?${qs.toString()}`);
        const posts = data.posts || [];
        state.hasMore = Boolean(data.pagination?.hasMore);

        if (!append) {
            container.innerHTML = posts.length
                ? posts.map(renderPostCard).join('')
                : '<div class="card border-0 shadow-sm rounded-4 p-5 text-center text-muted">Bu toplulukta henüz gönderi yok. İlk paylaşan sen ol!</div>';
        } else {
            container.insertAdjacentHTML('beforeend', posts.map(renderPostCard).join(''));
        }

        loadMoreBtn?.classList.toggle('d-none', !state.hasMore);
    } catch (err) {
        container.innerHTML = `<div class="alert alert-danger">${escapeHtml(err.message)}</div>`;
    } finally {
        state.loading = false;
    }
}

(async () => {
    await initAuth();
    renderNavbar();
    initRealtime();

    attachPostListHandlers(document.getElementById('communityPostsContainer'));

    document.getElementById('joinCommunityBtn')?.addEventListener('click', async () => {
        if (!requireAuthOrRedirect()) return;
        try {
            const res = await apiFetch(`/communities/${encodeURIComponent(communityName)}/join`, { method: 'POST' });
            const joinBtn = document.getElementById('joinCommunityBtn');
            joinBtn.textContent = res.joined ? 'Üyesin (Ayrıl)' : 'Topluluğa Katıl';
            joinBtn.className = `btn rounded-pill px-4 fw-semibold ${res.joined ? 'btn-soft' : 'btn-primary'}`;
            if (state.community) {
                state.community.member_count = res.member_count;
                document.getElementById('commStats').textContent = `${res.member_count} üye · ${state.community.post_count} gönderi`;
            }
            showToast(res.joined ? 'Topluluğa katıldınız!' : 'Topluluktan ayrıldınız.', 'success');
        } catch (err) {
            showToast(err.message || 'İşlem başarısız.', 'danger');
        }
    });

    document.getElementById('sortControls')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-sort]');
        if (!btn) return;
        state.sort = btn.dataset.sort;
        document.querySelectorAll('#sortControls [data-sort]').forEach((b) => b.classList.toggle('active', b === btn));
        loadCommunityPosts();
    });

    document.getElementById('loadMoreBtn')?.addEventListener('click', () => {
        if (!state.hasMore || state.loading) return;
        state.page += 1;
        loadCommunityPosts({ append: true });
    });

    await loadCommunityHeader();
    if (state.community) {
        await loadCommunityPosts();
    }
})();
