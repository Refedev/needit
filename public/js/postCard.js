import { apiFetch } from './api.js';
import { getCurrentUser, requireAuthOrRedirect } from './state.js';
import { escapeHtml, stripHtml, safeUrl, parseMedia, formatRelativeTime } from './sanitize.js';
import { showToast } from './toast.js';

function ensureReportModal() {
    if (document.getElementById('reportModal')) return;
    document.body.insertAdjacentHTML('beforeend', `
    <div class="modal fade" id="reportModal" tabindex="-1" aria-hidden="true">
      <div class="modal-dialog modal-dialog-centered">
        <div class="modal-content rounded-4 shadow">
          <div class="modal-header border-bottom-0">
            <h5 class="modal-title fw-bold">İçeriği Şikayet Et</h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Kapat"></button>
          </div>
          <form id="reportForm">
            <div class="modal-body pt-0">
              <p class="small text-muted">Bu içeriğin neden kurallara aykırı olduğunu kısaca açıklayın.</p>
              <textarea id="reportReasonInput" class="form-control bg-soft" rows="3" minlength="5" maxlength="300" required placeholder="Örn: Spam, hakaret veya yanıltıcı bilgi..."></textarea>
            </div>
            <div class="modal-footer border-top-0">
              <button type="button" class="btn btn-soft rounded-pill px-3" data-bs-dismiss="modal">İptal</button>
              <button type="submit" class="btn btn-danger rounded-pill px-4">Gönder</button>
            </div>
          </form>
        </div>
      </div>
    </div>`);
}

let reportTarget = null;
let reportBound = false;

export function openReportModal(targetType, targetId) {
    if (!requireAuthOrRedirect()) return;
    ensureReportModal();
    reportTarget = { targetType, targetId };
    document.getElementById('reportReasonInput').value = '';

    if (!reportBound) {
        reportBound = true;
        document.getElementById('reportForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            if (!reportTarget) return;
            const reason = document.getElementById('reportReasonInput').value.trim();
            try {
                const path = reportTarget.targetType === 'comment'
                    ? `/comments/${reportTarget.targetId}/report`
                    : `/posts/${reportTarget.targetId}/report`;
                await apiFetch(path, { method: 'POST', body: { reason } });
                window.bootstrap.Modal.getOrCreateInstance(document.getElementById('reportModal')).hide();
                showToast('Şikayetiniz moderatörlere iletildi.', 'success');
            } catch (err) {
                showToast(err.message || 'Şikayet gönderilemedi.', 'danger');
            }
        });
    }

    window.bootstrap.Modal.getOrCreateInstance(document.getElementById('reportModal')).show();
}

export function renderMediaGallery(post, { isDetail = false } = {}) {
    const items = parseMedia(post);
    if (!items.length) return '';

    const maxHeight = isDetail ? '480px' : '280px';
    return `<div class="d-flex flex-wrap gap-2 mt-2 px-3 pb-2">` + items.map((m) => {
        const url = safeUrl(m.url);
        if (!url) return '';
        if (m.type === 'video') {
            return `<video src="${escapeHtml(url)}" class="post-media rounded-3 w-100 shadow-sm" style="max-height:${maxHeight};" controls preload="metadata"></video>`;
        }
        return `
            <a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" class="d-inline-block" data-stop-card="true">
                <img src="${escapeHtml(url)}" class="post-media rounded-3 shadow-sm" style="max-height:${maxHeight}; width:auto; max-width:100%;" loading="lazy" alt="Gönderi medyası">
            </a>
        `;
    }).join('') + `</div>`;
}

export function renderPostCard(post) {
    const currentUser = getCurrentUser();
    const isOwner = currentUser && currentUser.username === post.username;
    const avatar = safeUrl(post.avatar_url);
    const initial = escapeHtml((post.username || '?').charAt(0).toUpperCase());
    const editedHtml = post.is_edited ? '<span class="text-muted small fst-italic ms-1">(Düzenlendi)</span>' : '';

    const communityBadge = post.community_name
        ? `<a href="community.html?name=${encodeURIComponent(post.community_name)}" class="badge rounded-pill text-decoration-none me-2" style="background-color:${escapeHtml(post.community_banner_color || '#4a76a8')}; color:#fff;" data-stop-card="true">n/${escapeHtml(post.community_name)}</a>`
        : '';

    const flairBadge = post.flair
        ? `<span class="badge rounded-pill bg-secondary-subtle text-secondary-emphasis border ms-2 fw-medium">${escapeHtml(post.flair)}</span>`
        : '';

    const linkPreview = post.link_url && safeUrl(post.link_url)
        ? `<a href="${escapeHtml(safeUrl(post.link_url))}" target="_blank" rel="noopener noreferrer nofollow" class="d-inline-flex align-items-center gap-1 small text-primary text-decoration-none bg-soft border px-3 py-1 rounded-pill mb-2" data-stop-card="true"><i class="bi bi-box-arrow-up-right"></i> <span class="text-truncate" style="max-width:300px;">${escapeHtml(post.link_url)}</span></a>`
        : '';

    const snippet = stripHtml(post.content || '');
    const snippetHtml = snippet
        ? `<p class="mb-2 post-snippet">${escapeHtml(snippet.slice(0, 260))}${snippet.length > 260 ? '...' : ''}</p>`
        : '';

    const upActive = post.user_vote === 1 ? 'active' : '';
    const downActive = post.user_vote === -1 ? 'active' : '';
    const voteStateClass = post.user_vote === 1 ? 'is-upvoted' : (post.user_vote === -1 ? 'is-downvoted' : '');
    const savedIconClass = post.is_saved ? 'bi-bookmark-fill' : 'bi-bookmark';
    const savedPillClass = post.is_saved ? 'is-saved' : '';

    return `
    <article class="post-card" data-post-id="${post.id}">
        <div class="post-header justify-content-between gap-2">
            <div class="d-flex align-items-center gap-2 flex-wrap">
                ${avatar
                    ? `<img src="${escapeHtml(avatar)}" class="post-avatar object-fit-cover mb-0" alt="">`
                    : `<div class="post-avatar mb-0">${initial}</div>`
                }
                <div>
                    <div class="d-flex align-items-center flex-wrap">
                        ${communityBadge}
                        <a href="profile.html?user=${encodeURIComponent(post.username)}" class="username text-decoration-none small" data-stop-card="true">u/${escapeHtml(post.username)}</a>
                    </div>
                    <span class="time">${formatRelativeTime(post.created_at)} ${editedHtml}</span>
                </div>
            </div>
            <div class="dropdown" data-stop-card="true">
                <button type="button" class="btn btn-sm btn-link text-muted" data-bs-toggle="dropdown" aria-label="Seçenekler"><i class="bi bi-three-dots"></i></button>
                <ul class="dropdown-menu dropdown-menu-end shadow">
                    ${isOwner ? `
                        <li><a class="dropdown-item" href="create.html?edit=${post.id}"><i class="bi bi-pencil me-2"></i>Düzenle</a></li>
                        <li><button type="button" class="dropdown-item text-danger" data-action="delete" data-post-id="${post.id}"><i class="bi bi-trash me-2"></i>Sil</button></li>
                    ` : ''}
                    <li><button type="button" class="dropdown-item" data-action="report" data-post-id="${post.id}"><i class="bi bi-flag me-2"></i>Şikayet Et</button></li>
                </ul>
            </div>
        </div>

        <div class="px-3 pb-2">
            <h5 class="fw-bold mb-2 post-title-link">
                <a href="post.html?id=${post.id}" class="text-decoration-none">${escapeHtml(post.title || 'Başlıksız Gönderi')}</a>
                ${flairBadge}
            </h5>
            ${linkPreview}
            ${snippetHtml}
        </div>

        ${renderMediaGallery(post)}

        <div class="post-footer justify-content-between align-items-center flex-wrap gap-2">
            <div class="d-flex align-items-center gap-2 flex-wrap">
                <div class="vote-controls ${voteStateClass}" data-stop-card="true">
                    <button type="button" class="vote-btn upvote ${upActive}" data-action="vote" data-vote="1" data-post-id="${post.id}" aria-label="Yukarı Oy">
                        <i class="bi bi-arrow-up-circle${upActive ? '-fill' : ''}"></i>
                    </button>
                    <span class="vote-score" data-score-for="${post.id}">${post.score}</span>
                    <button type="button" class="vote-btn downvote ${downActive}" data-action="vote" data-vote="-1" data-post-id="${post.id}" aria-label="Aşağı Oy">
                        <i class="bi bi-arrow-down-circle${downActive ? '-fill' : ''}"></i>
                    </button>
                </div>

                <a href="post.html?id=${post.id}#comments" class="action-pill">
                    <i class="bi bi-chat-text"></i><span>${post.comment_count || 0} Yorum</span>
                </a>

                <span class="action-pill action-pill-static d-none d-sm-inline-flex" title="Ödüller">
                    <i class="bi bi-gift"></i><span>${post.award_count || 0}</span>
                </span>
            </div>

            <div class="d-flex align-items-center gap-2" data-stop-card="true">
                <button type="button" class="icon-pill ${savedPillClass}" data-action="save" data-post-id="${post.id}" title="Kaydet" aria-label="Kaydet">
                    <i class="bi ${savedIconClass}"></i>
                </button>
                <button type="button" class="icon-pill" data-action="share" data-post-id="${post.id}" title="Bağlantıyı Kopyala" aria-label="Paylaş">
                    <i class="bi bi-share"></i>
                </button>
            </div>
        </div>
    </article>`;
}

export function attachPostListHandlers(container, { onDeleted } = {}) {
    if (!container || container.dataset.handlersAttached) return;
    container.dataset.handlersAttached = '1';

    container.addEventListener('click', async (e) => {
        const actionBtn = e.target.closest('[data-action]');
        if (!actionBtn) {
            if (e.target.closest('[data-stop-card]') || e.target.closest('a, button, video, input')) return;
            const card = e.target.closest('.post-card[data-post-id]');
            if (card) {
                window.location.href = `post.html?id=${card.dataset.postId}`;
            }
            return;
        }

        e.stopPropagation();
        const action = actionBtn.dataset.action;
        const postId = Number(actionBtn.dataset.postId);

        if (action === 'share') {
            const url = `${window.location.origin}/post.html?id=${postId}`;
            try {
                await navigator.clipboard.writeText(url);
                showToast('Gönderi bağlantısı kopyalandı!', 'success');
            } catch {
                showToast(url, 'info');
            }
            return;
        }

        if (action === 'report') {
            openReportModal('post', postId);
            return;
        }

        if (action === 'vote') {
            if (!requireAuthOrRedirect()) return;
            const voteType = Number(actionBtn.dataset.vote);
            try {
                const res = await apiFetch(`/posts/${postId}/vote`, {
                    method: 'POST',
                    body: { voteType }
                });
                const card = actionBtn.closest('.post-card');
                if (card) {
                    const voteControls = card.querySelector('.vote-controls');
                    const scoreEl = card.querySelector(`[data-score-for="${postId}"]`);
                    const upBtn = card.querySelector('.vote-btn.upvote');
                    const downBtn = card.querySelector('.vote-btn.downvote');
                    if (scoreEl) scoreEl.textContent = String(res.score);
                    if (voteControls) {
                        voteControls.classList.toggle('is-upvoted', res.user_vote === 1);
                        voteControls.classList.toggle('is-downvoted', res.user_vote === -1);
                    }
                    if (upBtn) {
                        const active = res.user_vote === 1;
                        upBtn.classList.toggle('active', active);
                        upBtn.querySelector('i').className = `bi bi-arrow-up-circle${active ? '-fill' : ''}`;
                    }
                    if (downBtn) {
                        const active = res.user_vote === -1;
                        downBtn.classList.toggle('active', active);
                        downBtn.querySelector('i').className = `bi bi-arrow-down-circle${active ? '-fill' : ''}`;
                    }
                }
            } catch (err) {
                showToast(err.message || 'Oy verilemedi.', 'danger');
            }
            return;
        }

        if (action === 'save') {
            if (!requireAuthOrRedirect()) return;
            try {
                const res = await apiFetch(`/posts/${postId}/save`, { method: 'POST' });
                actionBtn.classList.toggle('is-saved', Boolean(res.saved));
                const icon = actionBtn.querySelector('i');
                if (icon) {
                    icon.className = res.saved ? 'bi bi-bookmark-fill' : 'bi bi-bookmark';
                }
                showToast(res.saved ? 'Gönderi kaydedildi.' : 'Kayıtlılardan çıkarıldı.', 'success');
            } catch (err) {
                showToast(err.message || 'İşlem başarısız.', 'danger');
            }
            return;
        }

        if (action === 'delete') {
            if (!requireAuthOrRedirect()) return;
            if (!window.confirm('Bu gönderiyi silmek istediğinize emin misiniz?')) return;
            try {
                await apiFetch(`/posts/${postId}`, { method: 'DELETE' });
                showToast('Gönderi silindi.', 'success');
                const card = actionBtn.closest('.post-card');
                if (card) card.remove();
                if (onDeleted) onDeleted(postId);
            } catch (err) {
                showToast(err.message || 'Gönderi silinemedi.', 'danger');
            }
        }
    });
}
