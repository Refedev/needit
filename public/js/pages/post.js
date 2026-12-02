import { apiFetch } from '../api.js';
import { initAuth, getCurrentUser, refreshCurrentUser, requireAuthOrRedirect } from '../state.js';
import { renderNavbar } from '../navbar.js';
import { initRealtime } from '../dm.js';
import { renderMediaGallery, openReportModal } from '../postCard.js';
import { escapeHtml, sanitizeRichHtml, safeUrl, formatFullDate, formatRelativeTime } from '../sanitize.js';
import { showToast } from '../toast.js';

const urlParams = new URLSearchParams(window.location.search);
const postId = urlParams.get('id');
if (!postId) window.location.href = 'index.html';

let currentPost = null;
let awardCatalog = { awards: [], exclusiveAwards: [] };
let commentSort = 'best';

function buildCommentTree(flatComments) {
    const map = new Map();
    const roots = [];

    flatComments.forEach((c) => {
        map.set(c.id, { ...c, replies: [] });
    });

    map.forEach((node) => {
        if (node.parent_id && map.has(node.parent_id)) {
            map.get(node.parent_id).replies.push(node);
        } else {
            roots.push(node);
        }
    });

    return roots;
}

function renderCommentNode(c, depth = 0) {
    const me = getCurrentUser();
    const isOwner = me && me.username === c.username;
    const canDelete = isOwner || (currentPost && currentPost.is_moderator);
    const avatar = safeUrl(c.avatar_url);
    const initial = escapeHtml((c.username || '?').charAt(0).toUpperCase());
    const edited = c.is_edited ? '<span class="text-muted small fst-italic ms-1">(Düzenlendi)</span>' : '';
    const upActive = c.user_vote === 1 ? 'active' : '';
    const downActive = c.user_vote === -1 ? 'active' : '';
    const voteStateClass = c.user_vote === 1 ? 'is-upvoted' : (c.user_vote === -1 ? 'is-downvoted' : '');

    let commentMediaHtml = '';
    if (c.media_url) {
        commentMediaHtml = renderMediaGallery({ media_url: c.media_url, type: 'image' }, { isDetail: false });
    }

    const childrenHtml = c.replies && c.replies.length
        ? `<div class="comment-children mt-2">${c.replies.map((r) => renderCommentNode(r, depth + 1)).join('')}</div>`
        : '';

    return `
    <div class="comment-thread-node ${depth > 0 ? 'ms-3 ms-md-4 ps-3 comment-thread-line' : ''}" data-comment-id="${c.id}">
        <div class="comment-item">
            <div class="d-flex align-items-center justify-content-between gap-2 mb-2">
                <div class="d-flex align-items-center gap-2">
                    ${avatar
                        ? `<img src="${escapeHtml(avatar)}" class="rounded-circle object-fit-cover" style="width:26px;height:26px;" alt="">`
                        : `<div class="post-avatar mb-0" style="width:26px;height:26px;font-size:0.75rem;">${initial}</div>`
                    }
                    <a href="profile.html?user=${encodeURIComponent(c.username)}" class="username small text-decoration-none">u/${escapeHtml(c.username)}</a>
                    <span class="text-muted small" title="${formatFullDate(c.created_at)}">${formatRelativeTime(c.created_at)} ${edited}</span>
                </div>
                <div class="d-flex align-items-center gap-1">
                    <button type="button" class="btn btn-sm btn-link text-muted py-0 px-1 text-decoration-none" data-comment-action="toggle-collapse" data-comment-id="${c.id}" title="Daralt / Genişlet">[−]</button>
                    <div class="dropdown">
                        <button type="button" class="btn btn-sm btn-link text-muted py-0 px-1" data-bs-toggle="dropdown"><i class="bi bi-three-dots"></i></button>
                        <ul class="dropdown-menu dropdown-menu-end shadow">
                            ${isOwner ? `<li><button type="button" class="dropdown-item" data-comment-action="edit" data-comment-id="${c.id}"><i class="bi bi-pencil me-2"></i>Düzenle</button></li>` : ''}
                            ${canDelete ? `<li><button type="button" class="dropdown-item text-danger" data-comment-action="delete" data-comment-id="${c.id}"><i class="bi bi-trash me-2"></i>Sil</button></li>` : ''}
                            <li><button type="button" class="dropdown-item" data-comment-action="report" data-comment-id="${c.id}"><i class="bi bi-flag me-2"></i>Şikayet Et</button></li>
                        </ul>
                    </div>
                </div>
            </div>

            <div class="comment-body-wrap">
                <div class="comment-text mb-2" style="white-space: pre-wrap;">${escapeHtml(c.content)}</div>
                ${commentMediaHtml}

                <div class="d-flex align-items-center gap-2 mt-2">
                    <div class="vote-controls vote-controls-sm ${voteStateClass}">
                        <button type="button" class="vote-btn upvote py-0 px-2 fs-6 ${upActive}" data-comment-action="vote" data-vote="1" data-comment-id="${c.id}" aria-label="Yorumu Beğen">
                            <i class="bi bi-arrow-up-circle${upActive ? '-fill' : ''}"></i>
                        </button>
                        <span class="vote-score small" data-comment-score="${c.id}">${c.score}</span>
                        <button type="button" class="vote-btn downvote py-0 px-2 fs-6 ${downActive}" data-comment-action="vote" data-vote="-1" data-comment-id="${c.id}" aria-label="Yorumu Beğenme">
                            <i class="bi bi-arrow-down-circle${downActive ? '-fill' : ''}"></i>
                        </button>
                    </div>
                    <button type="button" class="action-pill action-pill-sm" data-comment-action="reply" data-comment-id="${c.id}">
                        <i class="bi bi-reply"></i><span>Yanıtla</span>
                    </button>
                </div>

                <div class="reply-box mt-2 d-none" id="reply-box-${c.id}">
                    <form class="reply-form d-flex gap-2" data-parent-id="${c.id}">
                        <input type="text" class="form-control form-control-sm rounded-pill bg-soft" placeholder="Yanıtını yaz..." maxlength="5000" required>
                        <button type="submit" class="btn btn-sm btn-primary rounded-pill px-3">Gönder</button>
                        <button type="button" class="btn btn-sm btn-soft rounded-pill px-3" data-comment-action="cancel-reply" data-comment-id="${c.id}">İptal</button>
                    </form>
                </div>
            </div>
        </div>
        ${childrenHtml}
    </div>`;
}

async function loadComments() {
    const list = document.getElementById('comments-list');
    if (!list) return;
    try {
        const flat = await apiFetch(`/comments/${postId}?sort=${commentSort}`);
        if (!flat.length) {
            list.innerHTML = '<div class="text-center text-muted py-4">Henüz yorum yok. İlk yorumu sen yap!</div>';
            return;
        }
        const tree = buildCommentTree(flat);
        list.innerHTML = tree.map((node) => renderCommentNode(node, 0)).join('');
    } catch {
        list.innerHTML = '<div class="alert alert-danger">Yorumlar yüklenemedi.</div>';
    }
}

function renderAwardsStrip(awards) {
    if (!awards || !awards.length) return '';
    return `<div class="ms-auto d-flex flex-wrap gap-1">` +
        awards.map((a) => `<span class="award-badge" title="${escapeHtml(a.award_type)}">${escapeHtml(a.icon || '🏆')} ${a.count}</span>`).join('') +
        `</div>`;
}

async function loadPost() {
    const container = document.getElementById('singlePostContainer');
    try {
        const post = await apiFetch(`/posts/${postId}`);
        currentPost = post;
        document.title = `Needit - ${post.title || 'Gönderi Detayı'}`;

        const me = getCurrentUser();
        const isOwner = me && me.username === post.username;
        const canDelete = isOwner || post.is_moderator;
        const avatar = safeUrl(post.avatar_url);
        const initial = escapeHtml(post.username.charAt(0).toUpperCase());
        const editedHtml = post.is_edited ? '<span class="text-muted small fst-italic ms-1">(Düzenlendi)</span>' : '';
        const communityBadge = post.community_name
            ? `<a href="community.html?name=${encodeURIComponent(post.community_name)}" class="badge rounded-pill text-decoration-none me-2" style="background-color:${escapeHtml(post.community_banner_color || '#4a76a8')}; color:#fff;">n/${escapeHtml(post.community_name)}</a>`
            : '';
        const flairBadge = post.flair
            ? `<span class="badge rounded-pill bg-secondary-subtle text-secondary-emphasis border ms-2">${escapeHtml(post.flair)}</span>`
            : '';
        const linkHtml = post.link_url && safeUrl(post.link_url)
            ? `<div class="px-3 mb-2"><a href="${escapeHtml(safeUrl(post.link_url))}" target="_blank" rel="noopener noreferrer nofollow" class="btn btn-sm btn-outline-primary rounded-pill"><i class="bi bi-box-arrow-up-right me-1"></i>${escapeHtml(post.link_url)}</a></div>`
            : '';

        const upActive = post.user_vote === 1 ? 'active' : '';
        const downActive = post.user_vote === -1 ? 'active' : '';
        const voteStateClass = post.user_vote === 1 ? 'is-upvoted' : (post.user_vote === -1 ? 'is-downvoted' : '');
        const savedIconClass = post.is_saved ? 'bi-bookmark-fill' : 'bi-bookmark';
        const savedPillClass = post.is_saved ? 'is-saved' : '';

        container.innerHTML = `
        <article class="post-card mb-4">
            <div class="post-header justify-content-between">
                <div class="d-flex align-items-center gap-2">
                    ${avatar
                        ? `<img src="${escapeHtml(avatar)}" class="post-avatar object-fit-cover mb-0" alt="">`
                        : `<div class="post-avatar mb-0">${initial}</div>`
                    }
                    <div>
                        <div class="d-flex align-items-center flex-wrap">
                            ${communityBadge}
                            <a href="profile.html?user=${encodeURIComponent(post.username)}" class="username text-decoration-none">u/${escapeHtml(post.username)}</a>
                            <span class="karma-pill ms-2">${post.user_karma} Karma</span>
                        </div>
                        <span class="time" title="${formatFullDate(post.created_at)}">${formatFullDate(post.created_at)} ${editedHtml}</span>
                    </div>
                </div>
                <div class="dropdown">
                    <button type="button" class="btn btn-sm btn-link text-muted" data-bs-toggle="dropdown"><i class="bi bi-three-dots"></i></button>
                    <ul class="dropdown-menu dropdown-menu-end shadow">
                        ${isOwner ? `<li><a class="dropdown-item" href="create.html?edit=${post.id}"><i class="bi bi-pencil me-2"></i>Düzenle</a></li>` : ''}
                        ${canDelete ? `<li><button type="button" class="dropdown-item text-danger" id="deleteSinglePostBtn"><i class="bi bi-trash me-2"></i>Sil</button></li>` : ''}
                        <li><button type="button" class="dropdown-item" id="reportSinglePostBtn"><i class="bi bi-flag me-2"></i>Şikayet Et</button></li>
                    </ul>
                </div>
            </div>

            <div class="px-3 pb-2">
                <h3 class="fw-bold mb-2">${escapeHtml(post.title || 'Başlıksız Gönderi')} ${flairBadge}</h3>
            </div>
            ${linkHtml}
            ${post.content ? `<div class="post-content ql-editor px-3">${sanitizeRichHtml(post.content)}</div>` : ''}
            ${renderMediaGallery(post, { isDetail: true })}

            <div class="post-footer d-flex align-items-center flex-wrap gap-2">
                <div class="vote-controls ${voteStateClass}" id="singleVoteControls">
                    <button type="button" class="vote-btn upvote ${upActive}" id="singleUpvoteBtn" aria-label="Yukarı Oy">
                        <i class="bi bi-arrow-up-circle${upActive ? '-fill' : ''}"></i>
                    </button>
                    <span class="vote-score" id="singlePostScore">${post.score}</span>
                    <button type="button" class="vote-btn downvote ${downActive}" id="singleDownvoteBtn" aria-label="Aşağı Oy">
                        <i class="bi bi-arrow-down-circle${downActive ? '-fill' : ''}"></i>
                    </button>
                </div>

                <button type="button" class="action-pill action-pill-award" id="openAwardModalBtn">
                    <i class="bi bi-gift"></i><span>Ödül Ver</span>
                </button>
                <button type="button" class="icon-pill ${savedPillClass}" id="saveSinglePostBtn" title="Kaydet" aria-label="Kaydet">
                    <i class="bi ${savedIconClass}"></i>
                </button>
                <button type="button" class="icon-pill" id="shareSinglePostBtn" title="Paylaş" aria-label="Paylaş">
                    <i class="bi bi-share"></i>
                </button>

                <div id="postAwardsStrip" class="ms-auto d-flex flex-wrap gap-1">${renderAwardsStrip(post.awards)}</div>
            </div>
        </article>

        <section id="comments" class="card rounded-4 mb-4">
            <div class="card-body p-3 p-md-4">
                <div class="d-flex justify-content-between align-items-center mb-3 flex-wrap gap-2">
                    <h5 class="fw-bold mb-0">Yorumlar (${post.comment_count || 0})</h5>
                    <select id="commentSortSelect" class="form-select form-select-sm w-auto rounded-pill bg-soft">
                        <option value="best">En İyi</option>
                        <option value="new">En Yeni</option>
                        <option value="old">En Eski</option>
                    </select>
                </div>

                <form id="topCommentForm" class="mb-4">
                    <textarea id="comment-input" class="form-control bg-soft rounded-3 mb-2" rows="2" placeholder="Düşüncelerini paylaş..." maxlength="5000"></textarea>
                    <div class="d-flex justify-content-between align-items-center gap-2 flex-wrap">
                        <input type="file" id="commentMediaInput" class="form-control form-control-sm w-auto" accept="image/*">
                        <button type="submit" class="btn btn-primary rounded-pill px-4 fw-semibold ms-auto">Yorum Gönder</button>
                    </div>
                </form>

                <div id="comments-list">
                    <div class="text-center text-muted small py-3">Yorumlar yükleniyor...</div>
                </div>
            </div>
        </section>`;

        bindPostDetailHandlers();
        loadComments();
    } catch {
        container.innerHTML = '<div class="alert alert-danger rounded-4">Gönderi bulunamadı veya silinmiş.</div>';
    }
}

function bindPostDetailHandlers() {
    const handleVote = async (voteType) => {
        if (!requireAuthOrRedirect()) return;
        try {
            const res = await apiFetch(`/posts/${postId}/vote`, {
                method: 'POST',
                body: { voteType }
            });
            document.getElementById('singlePostScore').textContent = String(res.score);
            const voteControls = document.getElementById('singleVoteControls');
            const up = document.getElementById('singleUpvoteBtn');
            const down = document.getElementById('singleDownvoteBtn');
            voteControls?.classList.toggle('is-upvoted', res.user_vote === 1);
            voteControls?.classList.toggle('is-downvoted', res.user_vote === -1);
            up.classList.toggle('active', res.user_vote === 1);
            up.querySelector('i').className = `bi bi-arrow-up-circle${res.user_vote === 1 ? '-fill' : ''}`;
            down.classList.toggle('active', res.user_vote === -1);
            down.querySelector('i').className = `bi bi-arrow-down-circle${res.user_vote === -1 ? '-fill' : ''}`;
        } catch (err) {
            showToast(err.message || 'Oy verilemedi.', 'danger');
        }
    };

    document.getElementById('singleUpvoteBtn')?.addEventListener('click', () => handleVote(1));
    document.getElementById('singleDownvoteBtn')?.addEventListener('click', () => handleVote(-1));

    document.getElementById('saveSinglePostBtn')?.addEventListener('click', async (e) => {
        if (!requireAuthOrRedirect()) return;
        const btn = e.currentTarget;
        try {
            const res = await apiFetch(`/posts/${postId}/save`, { method: 'POST' });
            btn.classList.toggle('is-saved', Boolean(res.saved));
            btn.querySelector('i').className = res.saved ? 'bi bi-bookmark-fill' : 'bi bi-bookmark';
            showToast(res.saved ? 'Gönderi kaydedildi.' : 'Kayıtlılardan çıkarıldı.', 'success');
        } catch (err) {
            showToast(err.message, 'danger');
        }
    });

    document.getElementById('shareSinglePostBtn')?.addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(window.location.href);
            showToast('Bağlantı kopyalandı!', 'success');
        } catch {
            showToast(window.location.href, 'info');
        }
    });

    document.getElementById('reportSinglePostBtn')?.addEventListener('click', () => openReportModal('post', Number(postId)));

    document.getElementById('deleteSinglePostBtn')?.addEventListener('click', async () => {
        if (!window.confirm('Bu gönderiyi silmek istediğinize emin misiniz?')) return;
        try {
            await apiFetch(`/posts/${postId}`, { method: 'DELETE' });
            window.location.href = 'index.html';
        } catch (err) {
            showToast(err.message || 'Silinemedi.', 'danger');
        }
    });

    document.getElementById('openAwardModalBtn')?.addEventListener('click', openAwardModal);

    document.getElementById('commentSortSelect')?.addEventListener('change', (e) => {
        commentSort = e.target.value;
        loadComments();
    });

    document.getElementById('topCommentForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!requireAuthOrRedirect()) return;
        const input = document.getElementById('comment-input');
        const fileInput = document.getElementById('commentMediaInput');
        const content = input.value.trim();
        const file = fileInput?.files[0];

        if (!content && !file) {
            showToast('Yorum yazın veya bir görsel seçin.', 'warning');
            return;
        }

        const formData = new FormData();
        formData.append('content', content);
        if (file) formData.append('media', file);

        try {
            await apiFetch(`/comments/${postId}`, { method: 'POST', body: formData });
            input.value = '';
            if (fileInput) fileInput.value = '';
            loadComments();
            showToast('Yorumunuz eklendi.', 'success');
        } catch (err) {
            showToast(err.message || 'Yorum gönderilemedi.', 'danger');
        }
    });

    const commentsList = document.getElementById('comments-list');
    commentsList?.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-comment-action]');
        if (!btn) return;

        const action = btn.dataset.commentAction;
        const cid = Number(btn.dataset.commentId);

        if (action === 'toggle-collapse') {
            const node = btn.closest('.comment-thread-node');
            const bodyWrap = node?.querySelector('.comment-body-wrap');
            const children = node?.querySelector('.comment-children');
            const collapsed = bodyWrap?.classList.toggle('d-none');
            if (children) children.classList.toggle('d-none', collapsed);
            btn.textContent = collapsed ? '[+]' : '[−]';
            return;
        }

        if (action === 'reply') {
            if (!requireAuthOrRedirect()) return;
            const box = document.getElementById(`reply-box-${cid}`);
            box?.classList.toggle('d-none');
            box?.querySelector('input')?.focus();
            return;
        }

        if (action === 'cancel-reply') {
            document.getElementById(`reply-box-${cid}`)?.classList.add('d-none');
            return;
        }

        if (action === 'report') {
            openReportModal('comment', cid);
            return;
        }

        if (action === 'vote') {
            if (!requireAuthOrRedirect()) return;
            const voteType = Number(btn.dataset.vote);
            try {
                const res = await apiFetch(`/comments/${cid}/vote`, {
                    method: 'POST',
                    body: { voteType }
                });
                const node = btn.closest('.comment-item');
                node.querySelector(`[data-comment-score="${cid}"]`).textContent = String(res.score);
                const voteControls = node.querySelector('.vote-controls');
                const up = node.querySelector('.vote-btn.upvote');
                const down = node.querySelector('.vote-btn.downvote');
                voteControls?.classList.toggle('is-upvoted', res.user_vote === 1);
                voteControls?.classList.toggle('is-downvoted', res.user_vote === -1);
                up.classList.toggle('active', res.user_vote === 1);
                up.querySelector('i').className = `bi bi-arrow-up-circle${res.user_vote === 1 ? '-fill' : ''}`;
                down.classList.toggle('active', res.user_vote === -1);
                down.querySelector('i').className = `bi bi-arrow-down-circle${res.user_vote === -1 ? '-fill' : ''}`;
            } catch (err) {
                showToast(err.message || 'Oy verilemedi.', 'danger');
            }
            return;
        }

        if (action === 'delete') {
            if (!window.confirm('Yorumu silmek istediğinize emin misiniz?')) return;
            try {
                await apiFetch(`/comments/${cid}`, { method: 'DELETE' });
                loadComments();
                showToast('Yorum silindi.', 'success');
            } catch (err) {
                showToast(err.message || 'Yorum silinemedi.', 'danger');
            }
            return;
        }

        if (action === 'edit') {
            const node = btn.closest('.comment-item');
            const textEl = node.querySelector('.comment-text');
            const currentText = textEl.textContent;
            textEl.innerHTML = `
                <form class="edit-comment-form d-flex gap-2 mt-1" data-edit-id="${cid}">
                    <input type="text" class="form-control form-control-sm bg-soft" value="${escapeHtml(currentText)}" maxlength="5000" required>
                    <button type="submit" class="btn btn-sm btn-primary rounded-pill px-3">Kaydet</button>
                    <button type="button" class="btn btn-sm btn-soft rounded-pill px-3" data-comment-action="cancel-edit">İptal</button>
                </form>`;
            return;
        }

        if (action === 'cancel-edit') {
            loadComments();
        }
    });

    commentsList?.addEventListener('submit', async (e) => {
        if (e.target.classList.contains('reply-form')) {
            e.preventDefault();
            if (!requireAuthOrRedirect()) return;
            const parentId = Number(e.target.dataset.parentId);
            const input = e.target.querySelector('input');
            const content = input.value.trim();
            if (!content) return;

            try {
                await apiFetch(`/comments/${postId}`, {
                    method: 'POST',
                    body: { content, parentId }
                });
                loadComments();
            } catch (err) {
                showToast(err.message || 'Yanıt gönderilemedi.', 'danger');
            }
            return;
        }

        if (e.target.classList.contains('edit-comment-form')) {
            e.preventDefault();
            const cid = Number(e.target.dataset.editId);
            const content = e.target.querySelector('input').value.trim();
            if (!content) return;

            try {
                await apiFetch(`/comments/${cid}`, {
                    method: 'PUT',
                    body: { content }
                });
                loadComments();
                showToast('Yorum güncellendi.', 'success');
            } catch (err) {
                showToast(err.message || 'Güncellenemedi.', 'danger');
            }
        }
    });
}

async function openAwardModal() {
    if (!requireAuthOrRedirect()) return;
    const me = getCurrentUser();
    if (currentPost && me && currentPost.user_id === me.id) {
        showToast('Kendi gönderinize ödül veremezsiniz.', 'warning');
        return;
    }

    const catalogEl = document.getElementById('awardCatalogRow');
    if (catalogEl && awardCatalog.awards.length) {
        catalogEl.innerHTML = awardCatalog.awards.map((a) => `
            <div class="col-4">
                <button type="button" class="btn award-option-card w-100 p-3" data-give-award="${escapeHtml(a.type)}" data-use-inv="false">
                    <div class="fs-1">${escapeHtml(a.icon)}</div>
                    <div class="fw-bold mt-1">${escapeHtml(a.type)}</div>
                    <div class="small text-muted">${a.cost} Karma</div>
                </button>
            </div>
        `).join('');
    }

    const exclEl = document.getElementById('exclusiveAwardsContainer');
    if (exclEl) {
        const myExclusive = me?.exclusiveAwards || [];
        if (!myExclusive.length) {
            exclEl.innerHTML = '<span class="small text-muted">Henüz özel başarım ödülünüz yok. Paylaşım yaparak kazanabilirsiniz!</span>';
        } else {
            exclEl.innerHTML = myExclusive.map((name) => {
                const info = awardCatalog.exclusiveAwards.find((x) => x.type === name);
                return `<span class="badge bg-primary-subtle text-primary-emphasis border rounded-pill px-3 py-2 me-1 mb-1">${escapeHtml(info?.icon || '🏅')} ${escapeHtml(name)}</span>`;
            }).join('');
        }
    }

    const modal = window.bootstrap.Modal.getOrCreateInstance(document.getElementById('awardModal'));
    modal.show();
    loadInventory();
}

async function loadInventory() {
    const invContainer = document.getElementById('inventoryContainer');
    if (!invContainer) return;
    invContainer.innerHTML = '<span class="small text-muted">Envanter yükleniyor...</span>';
    try {
        const items = await apiFetch('/auth/inventory');
        if (!items.length) {
            invContainer.innerHTML = '<span class="small text-muted">Envanterinizde ücretsiz gönderilebilecek ödül bulunmuyor.</span>';
            return;
        }
        invContainer.innerHTML = items.map((i) => `
            <button type="button" class="btn btn-sm btn-outline-success rounded-pill mb-1 me-1" data-give-award="${escapeHtml(i.award_type)}" data-use-inv="true">
                ${escapeHtml(i.icon || '🏆')} ${escapeHtml(i.award_type)} Gönder (Sahipsin: ${i.count})
            </button>
        `).join('');
    } catch {
        invContainer.innerHTML = '<span class="small text-danger">Envanter yüklenemedi.</span>';
    }
}

document.getElementById('awardModal')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-give-award]');
    if (!btn) return;
    const awardType = btn.dataset.giveAward;
    const useInventory = btn.dataset.useInv === 'true';

    btn.disabled = true;
    try {
        const res = await apiFetch(`/posts/${postId}/award`, {
            method: 'POST',
            body: { awardType, useInventory }
        });
        window.bootstrap.Modal.getOrCreateInstance(document.getElementById('awardModal')).hide();
        const strip = document.getElementById('postAwardsStrip');
        if (strip) strip.innerHTML = renderAwardsStrip(res.awards);
        await refreshCurrentUser();
        renderNavbar();
        showToast(res.message || 'Ödül gönderildi!', 'success');
    } catch (err) {
        showToast(err.message || 'Ödül gönderilemedi.', 'danger');
    } finally {
        btn.disabled = false;
    }
});

(async () => {
    await initAuth();
    renderNavbar();
    initRealtime();

    try {
        awardCatalog = await apiFetch('/posts/awards/catalog', { auth: false });
    } catch {
        awardCatalog = { awards: [], exclusiveAwards: [] };
    }

    await loadPost();
})();
