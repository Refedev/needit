import { apiFetch } from '../api.js';
import { initAuth, getCurrentUser, requireAuthOrRedirect } from '../state.js';
import { renderNavbar } from '../navbar.js';
import { initRealtime, emitSocketEvent } from '../dm.js';
import { renderPostCard, attachPostListHandlers, renderSkeletonCards } from '../postCard.js';
import { escapeHtml, safeUrl, formatRelativeTime } from '../sanitize.js';
import { showToast } from '../toast.js';
import { parseCommunityFromLocation, profileUrl, postUrl } from '../routes.js';
import { initShortcuts, resetShortcutSelection } from '../shortcuts.js';
import { renderCommentMarkdown } from '../markdown.js';

const communityName = parseCommunityFromLocation();
const urlParams = new URLSearchParams(window.location.search);

let state = {
    page: 1,
    sort: 'hot',
    flair: urlParams.get('flair') || '',
    viewMode: localStorage.getItem('needit_view_mode') || 'card',
    hasMore: false,
    loading: false,
    community: null
};

function renderRulesAccordion(rules) {
    const host = document.getElementById('commRulesList');
    if (!host) return;
    if (!rules || !rules.length) {
        host.innerHTML = '<div class="text-muted">Henüz kural eklenmemiş.</div>';
        return;
    }
    host.innerHTML = rules.map((r, i) => `
        <div class="accordion-item bg-transparent border-bottom">
            <h2 class="accordion-header">
                <button class="accordion-button collapsed bg-transparent py-2 px-0 small fw-semibold shadow-none" type="button" data-bs-toggle="collapse" data-bs-target="#rule-${i}" style="color: var(--text-main);">
                    ${i + 1}. ${escapeHtml(r.title)}
                </button>
            </h2>
            <div id="rule-${i}" class="accordion-collapse collapse" data-bs-parent="#commRulesList">
                <div class="accordion-body px-0 pt-0 pb-2 text-muted">${escapeHtml(r.description || 'Açıklama yok.')}</div>
            </div>
        </div>
    `).join('');
}

function renderModerators(mods) {
    const host = document.getElementById('commModsList');
    if (!host) return;
    if (!mods || !mods.length) {
        host.innerHTML = '<div class="text-muted">Moderatör bilgisi yok.</div>';
        return;
    }
    host.innerHTML = mods.map((m) => `
        <a href="${profileUrl(m.username)}" class="d-flex align-items-center justify-content-between text-decoration-none" style="color:var(--text-main);">
            <span class="fw-medium">u/${escapeHtml(m.username)}</span>
            <span class="badge bg-soft text-muted border rounded-pill">${m.role === 'admin' ? 'Kurucu' : 'Mod'}</span>
        </a>
    `).join('');
}

async function loadCommunityHeader() {
    try {
        const c = await apiFetch(`/communities/${encodeURIComponent(communityName)}`);
        state.community = c;

        document.title = `n/${c.name} — ${c.display_name}`;
        const banner = document.getElementById('commBanner');
        banner.style.backgroundColor = c.banner_color || '#4a76a8';
        if (safeUrl(c.banner_url)) {
            banner.style.backgroundImage = `url(${safeUrl(c.banner_url)})`;
        }

        const iconHost = document.getElementById('commIconHost');
        const iconUrl = safeUrl(c.icon_url);
        iconHost.innerHTML = iconUrl
            ? `<img src="${escapeHtml(iconUrl)}" class="community-hero-icon" alt="">`
            : `<div class="community-hero-icon" style="background:${escapeHtml(c.banner_color || '#4a76a8')};">${escapeHtml(c.name.charAt(0).toUpperCase())}</div>`;

        document.getElementById('commDisplayName').textContent = c.display_name;
        document.getElementById('commSlug').textContent = `n/${c.name}`;
        document.getElementById('commOnlineCount').textContent = String(c.online_count ?? 0);
        const rssLink = document.getElementById('commRssLink');
        if (rssLink) rssLink.href = `/n/${encodeURIComponent(c.name)}.rss`;
        document.getElementById('commDesc').textContent = c.description || 'Bu topluluk için henüz bir açıklama eklenmemiş.';
        document.getElementById('commMemberCount').textContent = String(c.member_count);
        document.getElementById('commPostCount').textContent = String(c.post_count);
        document.getElementById('commCreatedAt').textContent = new Date(c.created_at).toLocaleDateString('tr-TR');
        document.getElementById('createInCommBtn').href = `/submit?community=${c.id}`;

        const wikiEl = document.getElementById('commWikiContent');
        if (wikiEl) {
            wikiEl.innerHTML = c.wiki_content && c.wiki_content.trim()
                ? renderCommentMarkdown(c.wiki_content)
                : '<span class="text-muted">Bu topluluk için henüz wiki eklenmemiş.</span>';
        }

        renderFlairFilterBar(c.flairs || []);
        renderModFlairsList(c.flairs || []);

        const myFlairBox = document.getElementById('myUserFlairBox');
        if (myFlairBox && getCurrentUser() && c.is_member) {
            myFlairBox.classList.remove('d-none');
            const flairInput = document.getElementById('myUserFlairInput');
            if (flairInput) flairInput.value = c.user_flair || '';
            const userFlairs = (c.flairs || []).filter((f) => f.kind === 'user');
            const presetsEl = document.getElementById('myUserFlairPresets');
            if (presetsEl) {
                presetsEl.innerHTML = userFlairs.map((f) => `
                    <button type="button" class="flair-filter-pill py-0 px-2" data-pick-user-flair="${escapeHtml(f.label)}" style="background-color:${escapeHtml(f.bg_color)};color:${escapeHtml(f.text_color)};border:0;">
                        ${escapeHtml(f.label)}
                    </button>
                `).join('');
            }
        } else if (myFlairBox) {
            myFlairBox.classList.add('d-none');
        }

        renderRulesAccordion(c.rules || []);
        renderModerators(c.moderators || []);

        const joinBtn = document.getElementById('joinCommunityBtn');
        joinBtn.textContent = c.is_member ? 'Üyesin (Ayrıl)' : 'Topluluğa Katıl';
        joinBtn.className = `btn rounded-pill px-4 fw-semibold ${c.is_member ? 'btn-soft' : 'btn-primary'}`;

        if (getCurrentUser()) {
            const muteBtn = document.getElementById('muteCommunityBtn');
            muteBtn.classList.remove('d-none');
            muteBtn.querySelector('span').textContent = c.is_muted ? 'Sesi Aç' : 'Sessize Al';
        }

        if (c.user_role === 'admin' || c.user_role === 'moderator') {
            document.getElementById('openModModalBtn')?.classList.remove('d-none');
            document.getElementById('modDisplayName').value = c.display_name || '';
            document.getElementById('modDescription').value = c.description || '';
            document.getElementById('modColor').value = c.banner_color || '#4a76a8';
            document.getElementById('modRulesText').value = (c.rules || [])
                .map((r) => `${r.title}${r.description ? ` | ${r.description}` : ''}`)
                .join('\n');
            const modWikiInput = document.getElementById('modWikiInput');
            if (modWikiInput) modWikiInput.value = c.wiki_content || '';
            if (c.user_role === 'admin') {
                document.getElementById('modTeamSection')?.classList.remove('d-none');
            }
        }
    } catch {
        document.getElementById('communityMain').innerHTML = `
            <div class="alert alert-danger rounded-4">Topluluk bulunamadı. <a href="/">Ana sayfaya dön</a></div>
        `;
    }
}

function renderFlairFilterBar(flairs) {
    const bar = document.getElementById('commFlairBar');
    if (!bar) return;
    const postFlairs = (flairs || []).filter((f) => f.kind === 'post');
    if (!postFlairs.length && !state.flair) {
        bar.classList.add('d-none');
        bar.innerHTML = '';
        return;
    }
    bar.classList.remove('d-none');
    bar.innerHTML = `
        <button type="button" class="flair-filter-pill ${!state.flair ? 'active' : ''}" data-filter-flair="">Tümü</button>
        ${postFlairs.map((f) => `
            <button type="button" class="flair-filter-pill ${state.flair.toLowerCase() === f.label.toLowerCase() ? 'active' : ''}" data-filter-flair="${escapeHtml(f.label)}" style="background-color:${escapeHtml(f.bg_color)};color:${escapeHtml(f.text_color)};border:0;">
                ${escapeHtml(f.label)}
            </button>
        `).join('')}
        ${state.flair && !postFlairs.some((f) => f.label.toLowerCase() === state.flair.toLowerCase()) ? `
            <button type="button" class="flair-filter-pill active" data-filter-flair="">${escapeHtml(state.flair)} <i class="bi bi-x"></i></button>
        ` : ''}
    `;
}

function renderModFlairsList(flairs) {
    const host = document.getElementById('modFlairsList');
    if (!host) return;
    if (!flairs.length) {
        host.innerHTML = '<span class="text-muted small">Henüz flair şablonu yok.</span>';
        return;
    }
    host.innerHTML = flairs.map((f) => `
        <span class="badge rounded-pill d-inline-flex align-items-center gap-2 py-1 px-3" style="background-color:${escapeHtml(f.bg_color)};color:${escapeHtml(f.text_color)};">
            <span>${escapeHtml(f.label)} (${f.kind === 'user' ? 'Üye' : 'Gönderi'})</span>
            <button type="button" class="btn btn-sm p-0 border-0 bg-transparent text-reset" data-delete-flair="${f.id}" aria-label="Flair sil"><i class="bi bi-x-lg"></i></button>
        </span>
    `).join('');
}

async function loadModLogs() {
    const host = document.getElementById('modLogsList');
    if (!host) return;
    host.innerHTML = '<div class="text-muted small">Yükleniyor...</div>';
    try {
        const logs = await apiFetch(`/communities/${encodeURIComponent(communityName)}/modlog`);
        if (!logs.length) {
            host.innerHTML = '<div class="text-muted small py-3 text-center">Henüz moderasyon işlemi kaydedilmemiş.</div>';
            return;
        }
        host.innerHTML = logs.map((l) => `
            <div class="d-flex justify-content-between align-items-start border-bottom py-2 small gap-2">
                <div>
                    <span class="badge bg-soft text-body border me-1">${escapeHtml(l.action)}</span>
                    <span class="fw-semibold">u/${escapeHtml(l.moderator_username || 'sistem')}</span>
                    ${l.details ? `<span class="text-muted ms-1">${escapeHtml(l.details)}</span>` : ''}
                </div>
                <span class="text-muted text-nowrap" style="font-size:0.74rem;">${formatRelativeTime(l.created_at)}</span>
            </div>
        `).join('');
    } catch {
        host.innerHTML = '<div class="text-danger small">Mod günlüğü yüklenemedi.</div>';
    }
}

async function loadCommunityPosts({ append = false } = {}) {
    const container = document.getElementById('communityPostsContainer');
    const loadMoreBtn = document.getElementById('loadMoreBtn');
    if (!container || state.loading) return;

    state.loading = true;
    if (!append) {
        state.page = 1;
        resetShortcutSelection();
        container.innerHTML = renderSkeletonCards(3);
    }

    try {
        const qs = new URLSearchParams({
            community: communityName,
            sort: state.sort,
            page: String(state.page),
            limit: '15'
        });
        if (state.flair) qs.set('flair', state.flair);
        const data = await apiFetch(`/posts?${qs.toString()}`);
        const posts = data.posts || [];
        state.hasMore = Boolean(data.pagination?.hasMore);

        const opts = { viewMode: state.viewMode };
        if (!append) {
            container.innerHTML = posts.length
                ? posts.map((p) => renderPostCard(p, opts)).join('')
                : `<div class="card rounded-4 p-5 text-center text-muted">
                       <div class="empty-state-icon"><i class="bi bi-chat-square-text" aria-hidden="true"></i></div>
                       <p class="mb-0 fw-medium">Bu toplulukta henüz gönderi yok. İlk paylaşan sen ol!</p>
                   </div>`;
        } else {
            container.insertAdjacentHTML('beforeend', posts.map((p) => renderPostCard(p, opts)).join(''));
        }

        loadMoreBtn?.classList.toggle('d-none', !state.hasMore);
    } catch (err) {
        container.innerHTML = `<div class="alert alert-danger">${escapeHtml(err.message)}</div>`;
    } finally {
        state.loading = false;
    }
}

async function loadModQueue() {
    const reportsEl = document.getElementById('modReportsList');
    const bansEl = document.getElementById('modBansList');
    try {
        const [reports, bans] = await Promise.all([
            apiFetch(`/communities/${encodeURIComponent(communityName)}/reports`),
            apiFetch(`/communities/${encodeURIComponent(communityName)}/bans`)
        ]);

        if (!reports.length) {
            reportsEl.innerHTML = '<div class="text-muted small py-3 text-center">Açık şikayet bulunmuyor.</div>';
        } else {
            reportsEl.innerHTML = reports.map((r) => `
                <div class="border rounded-3 p-3 mb-2 ${r.status !== 'open' ? 'opacity-75' : ''}">
                    <div class="d-flex justify-content-between align-items-start gap-2 mb-1">
                        <div>
                            <span class="badge bg-soft text-body border me-1">${r.target_type === 'post' ? 'Gönderi' : 'Yorum'}</span>
                            <span class="badge ${r.status === 'open' ? 'karma-pill' : 'bg-secondary'}">${escapeHtml(r.status)}</span>
                            <span class="small text-muted ms-1">Raporlayan: u/${escapeHtml(r.reporter_username)} &middot; ${formatRelativeTime(r.created_at)}</span>
                        </div>
                        ${r.post_id ? `<a href="${postUrl({ id: r.post_id, community_name: communityName, title: r.post_title })}" class="small">Aç</a>` : ''}
                    </div>
                    <div class="small fw-semibold mb-1">Sebep: ${escapeHtml(r.reason)}</div>
                    <div class="small text-muted mb-2">${escapeHtml(r.target_type === 'post' ? (r.post_title || '') : (r.comment_content || '[silindi]'))}</div>
                    ${r.status === 'open' ? `
                        <div class="d-flex gap-2">
                            <button type="button" class="btn btn-sm btn-danger rounded-pill px-3" data-resolve-report="${r.id}" data-r-status="resolved" data-r-action="remove">İçeriği Kaldır</button>
                            <button type="button" class="btn btn-sm btn-soft rounded-pill px-3" data-resolve-report="${r.id}" data-r-status="dismissed" data-r-action="none">Reddet</button>
                        </div>
                    ` : ''}
                </div>
            `).join('');
        }

        if (!bans.length) {
            bansEl.innerHTML = '<div class="text-muted small py-2">Yasaklı kullanıcı yok.</div>';
        } else {
            bansEl.innerHTML = bans.map((b) => `
                <div class="d-flex justify-content-between align-items-center border rounded-3 p-2 mb-2">
                    <div>
                        <div class="fw-semibold small">u/${escapeHtml(b.username)}</div>
                        <div class="text-muted" style="font-size:0.75rem;">${escapeHtml(b.reason || 'Sebep belirtilmedi')}</div>
                    </div>
                    <button type="button" class="btn btn-sm btn-soft rounded-pill px-3" data-unban-user="${b.user_id}">Yasağı Kaldır</button>
                </div>
            `).join('');
        }
    } catch {
        reportsEl.innerHTML = '<div class="text-danger small">Moderasyon verileri yüklenemedi.</div>';
    }
}

function bindModEvents() {
    document.getElementById('openModModalBtn')?.addEventListener('click', () => {
        window.bootstrap.Modal.getOrCreateInstance(document.getElementById('modToolsModal')).show();
        loadModQueue();
    });

    document.getElementById('modReportsList')?.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-resolve-report]');
        if (!btn) return;
        const id = btn.dataset.resolveReport;
        try {
            await apiFetch(`/communities/${encodeURIComponent(communityName)}/reports/${id}`, {
                method: 'PUT',
                body: { status: btn.dataset.rStatus, action: btn.dataset.rAction }
            });
            showToast('Şikayet işlendi.', 'success');
            loadModQueue();
            loadCommunityPosts();
        } catch (err) {
            showToast(err.message || 'İşlem başarısız.', 'danger');
        }
    });

    document.getElementById('modBanForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const username = document.getElementById('banUsernameInput').value.trim();
        const reason = document.getElementById('banReasonInput').value.trim();
        try {
            await apiFetch(`/communities/${encodeURIComponent(communityName)}/bans`, {
                method: 'POST',
                body: { username, reason }
            });
            e.target.reset();
            showToast(`${username} yasaklandı.`, 'success');
            loadModQueue();
        } catch (err) {
            showToast(err.message || 'Yasaklanamadı.', 'danger');
        }
    });

    document.getElementById('modBansList')?.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-unban-user]');
        if (!btn) return;
        try {
            await apiFetch(`/communities/${encodeURIComponent(communityName)}/bans/${btn.dataset.unbanUser}`, { method: 'DELETE' });
            showToast('Yasak kaldırıldı.', 'success');
            loadModQueue();
        } catch (err) {
            showToast(err.message || 'İşlem başarısız.', 'danger');
        }
    });

    document.getElementById('modSettingsForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const display_name = document.getElementById('modDisplayName').value.trim();
        const description = document.getElementById('modDescription').value.trim();
        const banner_color = document.getElementById('modColor').value;
        const rulesRaw = document.getElementById('modRulesText').value;
        const rules = rulesRaw
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean)
            .slice(0, 15)
            .map((line) => {
                const [title, ...rest] = line.split('|');
                return { title: title.trim(), description: rest.join('|').trim() };
            })
            .filter((r) => r.title.length >= 2);

        try {
            await apiFetch(`/communities/${encodeURIComponent(communityName)}`, {
                method: 'PUT',
                body: { display_name, description, banner_color, rules }
            });
            showToast('Topluluk ayarları güncellendi.', 'success');
            loadCommunityHeader();
        } catch (err) {
            showToast(err.message || 'Ayarlar kaydedilemedi.', 'danger');
        }
    });

    const uploadCommMedia = async (file, kind) => {
        if (!file) return;
        const fd = new FormData();
        fd.append('image', file);
        fd.append('kind', kind);
        try {
            await apiFetch(`/communities/${encodeURIComponent(communityName)}/media`, { method: 'POST', body: fd });
            showToast('Topluluk görseli güncellendi.', 'success');
            loadCommunityHeader();
        } catch (err) {
            showToast(err.message || 'Görsel yüklenemedi.', 'danger');
        }
    };

    document.getElementById('modIconFile')?.addEventListener('change', (e) => uploadCommMedia(e.target.files[0], 'icon'));
    document.getElementById('modBannerFile')?.addEventListener('change', (e) => uploadCommMedia(e.target.files[0], 'banner'));

    document.getElementById('modAddForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const username = document.getElementById('newModUsername').value.trim();
        try {
            await apiFetch(`/communities/${encodeURIComponent(communityName)}/moderators`, {
                method: 'POST',
                body: { username, action: 'add' }
            });
            e.target.reset();
            showToast(`${username} moderatör olarak eklendi.`, 'success');
            loadCommunityHeader();
        } catch (err) {
            showToast(err.message || 'Moderatör eklenemedi.', 'danger');
        }
    });

    document.getElementById('modAddFlairForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const label = document.getElementById('flairLabelInput').value.trim();
        const kind = document.getElementById('flairKindSelect').value;
        const bg_color = document.getElementById('flairBgInput').value;
        const text_color = document.getElementById('flairTextInput').value;
        try {
            await apiFetch(`/communities/${encodeURIComponent(communityName)}/flairs`, {
                method: 'POST',
                body: { label, kind, bg_color, text_color }
            });
            e.target.reset();
            showToast('Flair eklendi.', 'success');
            loadCommunityHeader();
        } catch (err) {
            showToast(err.message || 'Flair eklenemedi.', 'danger');
        }
    });

    document.getElementById('modFlairsList')?.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-delete-flair]');
        if (!btn) return;
        try {
            await apiFetch(`/communities/${encodeURIComponent(communityName)}/flairs/${btn.dataset.deleteFlair}`, { method: 'DELETE' });
            showToast('Flair silindi.', 'success');
            loadCommunityHeader();
        } catch (err) {
            showToast(err.message || 'Flair silinemedi.', 'danger');
        }
    });

    document.getElementById('modWikiForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const wiki_content = document.getElementById('modWikiInput').value;
        try {
            await apiFetch(`/communities/${encodeURIComponent(communityName)}`, {
                method: 'PUT',
                body: { wiki_content }
            });
            showToast('Wiki güncellendi.', 'success');
            loadCommunityHeader();
        } catch (err) {
            showToast(err.message || 'Wiki kaydedilemedi.', 'danger');
        }
    });

    document.getElementById('openModLogTabBtn')?.addEventListener('click', loadModLogs);
}

(async () => {
    renderNavbar();
    const authPromise = initAuth();
    await authPromise;
    renderNavbar();
    initRealtime();

    attachPostListHandlers(document.getElementById('communityPostsContainer'), {
        onChanged: () => loadCommunityPosts()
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
            loadCommunityPosts();
        });
    }

    document.getElementById('joinCommunityBtn')?.addEventListener('click', async () => {
        if (!requireAuthOrRedirect()) return;
        const joinBtn = document.getElementById('joinCommunityBtn');
        const countEl = document.getElementById('commMemberCount');
        const wasMember = joinBtn.classList.contains('btn-soft');
        const prevCount = Number(countEl?.textContent || 0);
        const optimisticMember = !wasMember;
        joinBtn.textContent = optimisticMember ? 'Üyesin (Ayrıl)' : 'Topluluğa Katıl';
        joinBtn.className = `btn rounded-pill px-4 fw-semibold ${optimisticMember ? 'btn-soft' : 'btn-primary'}`;
        if (countEl) countEl.textContent = String(Math.max(0, prevCount + (optimisticMember ? 1 : -1)));
        try {
            const res = await apiFetch(`/communities/${encodeURIComponent(communityName)}/join`, { method: 'POST' });
            joinBtn.textContent = res.joined ? 'Üyesin (Ayrıl)' : 'Topluluğa Katıl';
            joinBtn.className = `btn rounded-pill px-4 fw-semibold ${res.joined ? 'btn-soft' : 'btn-primary'}`;
            if (countEl) countEl.textContent = String(res.member_count);
            showToast(res.joined ? 'Topluluğa katıldınız!' : 'Topluluktan ayrıldınız.', 'success');
        } catch (err) {
            joinBtn.textContent = wasMember ? 'Üyesin (Ayrıl)' : 'Topluluğa Katıl';
            joinBtn.className = `btn rounded-pill px-4 fw-semibold ${wasMember ? 'btn-soft' : 'btn-primary'}`;
            if (countEl) countEl.textContent = String(prevCount);
            showToast(err.message || 'İşlem başarısız.', 'danger');
        }
    });

    document.getElementById('muteCommunityBtn')?.addEventListener('click', async (e) => {
        if (!requireAuthOrRedirect()) return;
        const btn = e.currentTarget;
        const label = btn.querySelector('span');
        const wasMuted = label?.textContent === 'Sesi Aç';
        if (label) label.textContent = wasMuted ? 'Sessize Al' : 'Sesi Aç';
        try {
            const res = await apiFetch(`/communities/${encodeURIComponent(communityName)}/mute`, { method: 'POST' });
            if (label) label.textContent = res.muted ? 'Sesi Aç' : 'Sessize Al';
            showToast(res.muted ? 'Topluluk sessize alındı.' : 'Topluluk sesi açıldı.', 'success');
        } catch (err) {
            if (label) label.textContent = wasMuted ? 'Sesi Aç' : 'Sessize Al';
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

    const sentinel = document.getElementById('communitySentinel');
    if (sentinel && typeof window.IntersectionObserver !== 'undefined') {
        new window.IntersectionObserver((entries) => {
            if (entries[0].isIntersecting && state.hasMore && !state.loading) {
                state.page += 1;
                loadCommunityPosts({ append: true });
            }
        }, { rootMargin: '250px' }).observe(sentinel);
    }

    bindModEvents();
    initShortcuts({ containerId: 'communityPostsContainer' });

    document.getElementById('commMainTabs')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-comm-tab]');
        if (!btn) return;
        const tab = btn.dataset.commTab;
        document.querySelectorAll('[data-comm-tab]').forEach((b) => b.classList.toggle('active', b === btn));
        document.getElementById('commPostsPane')?.classList.toggle('d-none', tab !== 'posts');
        document.getElementById('commWikiPane')?.classList.toggle('d-none', tab !== 'wiki');
    });

    document.getElementById('commFlairBar')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-filter-flair]');
        if (!btn) return;
        state.flair = btn.dataset.filterFlair || '';
        const nextUrl = state.flair
            ? `/n/${encodeURIComponent(communityName)}?flair=${encodeURIComponent(state.flair)}`
            : `/n/${encodeURIComponent(communityName)}`;
        window.history.replaceState({}, '', nextUrl);
        renderFlairFilterBar(state.community?.flairs || []);
        loadCommunityPosts();
    });

    document.getElementById('myUserFlairPresets')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-pick-user-flair]');
        if (!btn) return;
        const input = document.getElementById('myUserFlairInput');
        if (input) input.value = btn.dataset.pickUserFlair;
    });

    document.getElementById('myUserFlairForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const user_flair = document.getElementById('myUserFlairInput').value.trim();
        try {
            await apiFetch(`/communities/${encodeURIComponent(communityName)}/my-flair`, {
                method: 'PUT',
                body: { user_flair: user_flair || null }
            });
            showToast(user_flair ? 'Topluluk flair’ınız güncellendi.' : 'Flair kaldırıldı.', 'success');
        } catch (err) {
            showToast(err.message || 'Flair kaydedilemedi.', 'danger');
        }
    });

    await loadCommunityHeader();
    if (state.community) {
        emitSocketEvent('join_community', state.community.name);
        window.addEventListener('pagehide', () => emitSocketEvent('leave_community', state.community.name));
        await loadCommunityPosts();
    }
})();
