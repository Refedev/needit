import { apiFetch } from './api.js';
import { getCurrentUser, requireAuthOrRedirect } from './state.js';
import { escapeHtml, stripHtml, safeUrl, parseMedia, formatRelativeTime } from './sanitize.js';
import { showToast } from './toast.js';
import { postUrl, communityUrl, profileUrl } from './routes.js';
import { confirmDialog } from './confirm.js';
import { bindLightboxDelegation } from './lightbox.js';
import { isPostVisited, markPostVisited } from './recent.js';
import { getNsfwMode } from './theme.js';

export function estimateReadingMinutes(htmlOrText) {
    const text = stripHtml(htmlOrText || '').trim();
    if (!text) return 0;
    const words = text.split(/\s+/).filter(Boolean).length;
    if (words < 120) return 0;
    return Math.max(1, Math.round(words / 200));
}

export async function shareUrlWithFallback({ title = 'Needit', url }) {
    const isCoarsePointer = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    if (isCoarsePointer && typeof navigator.share === 'function') {
        try {
            await navigator.share({ title, url });
            return;
        } catch (err) {
            if (err && err.name === 'AbortError') return;
        }
    }
    try {
        await navigator.clipboard.writeText(url);
        showToast('Bağlantı kopyalandı!', 'success');
    } catch {
        showToast(url, 'info');
    }
}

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

export function renderSkeletonCards(count = 3) {
    return Array.from({ length: count }, () => `
    <div class="skeleton-card" aria-hidden="true">
        <div class="d-flex align-items-center gap-2 mb-3">
            <div class="skeleton-circle"></div>
            <div class="flex-grow-1">
                <div class="skeleton-line w-25 mb-2"></div>
                <div class="skeleton-line w-25" style="height:9px;opacity:0.7;"></div>
            </div>
        </div>
        <div class="skeleton-line skeleton-line-lg w-75 mb-2"></div>
        <div class="skeleton-line w-50 mb-3"></div>
        <div class="skeleton-media mb-3"></div>
        <div class="d-flex gap-2">
            <div class="skeleton-line" style="width:92px;height:30px;border-radius:999px;"></div>
            <div class="skeleton-line" style="width:88px;height:30px;border-radius:999px;"></div>
        </div>
    </div>`).join('');
}

export function renderPostDetailSkeleton() {
    return `
    <div class="skeleton-card mb-4" aria-hidden="true">
        <div class="d-flex align-items-center gap-2 mb-3">
            <div class="skeleton-circle"></div>
            <div class="flex-grow-1">
                <div class="skeleton-line w-25 mb-2"></div>
                <div class="skeleton-line w-25" style="height:9px;opacity:0.7;"></div>
            </div>
        </div>
        <div class="skeleton-line skeleton-line-lg w-75 mb-3"></div>
        <div class="skeleton-line w-100 mb-2"></div>
        <div class="skeleton-line w-75 mb-3"></div>
        <div class="skeleton-media mb-3" style="height:260px;"></div>
        <div class="d-flex gap-2">
            <div class="skeleton-line" style="width:100px;height:32px;border-radius:999px;"></div>
            <div class="skeleton-line" style="width:92px;height:32px;border-radius:999px;"></div>
            <div class="skeleton-line" style="width:34px;height:34px;border-radius:50%;"></div>
        </div>
    </div>`;
}

export function renderMediaGallery(post, { isDetail = false } = {}) {
    const items = parseMedia(post);
    if (!items.length) return '';
    const lbGroup = `post-${post.id || 'media'}`;

    if (items.length === 1) {
        const m = items[0];
        const url = safeUrl(m.url);
        if (!url) return '';
        const maxHeight = isDetail ? '500px' : '360px';
        if (m.type === 'video') {
            return `<div class="mt-2 px-3 pb-2"><video src="${escapeHtml(url)}" class="post-media rounded-3 w-100 shadow-sm" style="max-height:${maxHeight};" controls preload="metadata"></video></div>`;
        }
        return `
        <div class="mt-2 px-3 pb-2">
            <a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" class="d-inline-block" data-stop-card="true" data-lightbox-group="${escapeHtml(lbGroup)}" data-lightbox-src="${escapeHtml(url)}">
                <img src="${escapeHtml(url)}" class="post-media rounded-3 shadow-sm" style="max-height:${maxHeight}; width:auto; max-width:100%;" loading="lazy" alt="Gönderi medyası">
            </a>
        </div>`;
    }

    const visibleItems = isDetail ? items : items.slice(0, 4);
    const gridCount = Math.min(visibleItems.length, 4);
    const extraCount = isDetail ? 0 : Math.max(0, items.length - 4);

    return `<div class="mt-2 px-3 pb-2"><div class="media-grid media-grid-${gridCount}">` + visibleItems.map((m, idx) => {
        const url = safeUrl(m.url);
        if (!url) return '';
        if (m.type === 'video') {
            return `<div class="media-grid-item"><video src="${escapeHtml(url)}" controls preload="metadata"></video></div>`;
        }
        const overlay = (!isDetail && idx === 3 && extraCount > 0)
            ? `<div class="media-more-overlay">+${extraCount}</div>`
            : '';
        return `
        <a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" class="media-grid-item d-block" data-stop-card="true" data-lightbox-group="${escapeHtml(lbGroup)}" data-lightbox-src="${escapeHtml(url)}">
            <img src="${escapeHtml(url)}" loading="lazy" alt="Gönderi medyası">
            ${overlay}
        </a>`;
    }).join('') + `</div></div>`;
}

export function renderPollHtml(poll, postId) {
    if (!poll || !Array.isArray(poll.options) || !poll.options.length) return '';
    const showResults = Boolean(poll.user_option_id) || poll.is_closed;

    return `
    <div class="poll-box px-3 pb-2" data-poll-for="${postId}" data-stop-card="true">
        <div class="d-flex flex-column gap-2">
            ${poll.options.map((opt) => {
                const isSelected = Number(poll.user_option_id) === Number(opt.id);
                if (showResults) {
                    return `
                    <div class="poll-option poll-option-result ${isSelected ? 'is-selected' : ''}">
                        <div class="poll-bar-fill" style="width:${opt.percentage}%"></div>
                        <div class="poll-option-content">
                            <span class="fw-medium small">${isSelected ? '<i class="bi bi-check-circle-fill text-primary me-1"></i>' : ''}${escapeHtml(opt.label)}</span>
                            <span class="small fw-bold">${opt.percentage}% <span class="text-muted fw-normal">(${opt.votes})</span></span>
                        </div>
                    </div>`;
                }
                return `
                <button type="button" class="poll-option poll-option-btn" data-action="poll-vote" data-post-id="${postId}" data-option-id="${opt.id}">
                    <span class="small fw-medium">${escapeHtml(opt.label)}</span>
                </button>`;
            }).join('')}
        </div>
        <div class="text-muted mt-2" style="font-size:0.75rem;">
            ${poll.total_votes} oy &middot; ${poll.is_closed ? 'Anket kapandı' : (poll.ends_at ? `Bitiş: ${new Date(poll.ends_at).toLocaleDateString('tr-TR')}` : 'Açık anket')}
        </div>
    </div>`;
}

export function renderCrosspostHtml(cp) {
    if (!cp) return '';
    const link = postUrl(cp);
    const snippet = stripHtml(cp.content || '');
    return `
    <div class="px-3 pb-2" data-stop-card="true">
        <a href="${link}" class="crosspost-embed d-block text-decoration-none p-3 rounded-3">
            <div class="d-flex align-items-center gap-2 small text-muted mb-1 flex-wrap">
                ${cp.community_name ? `<span class="fw-semibold" style="color:${escapeHtml(cp.community_banner_color || 'var(--primary-color)')};">n/${escapeHtml(cp.community_name)}</span>` : ''}
                <span>&middot; u/${escapeHtml(cp.username)}</span>
                <span>&middot; ${cp.score} puan &middot; ${cp.comment_count} yorum</span>
            </div>
            <div class="fw-bold mb-1" style="color:var(--text-main);">${escapeHtml(cp.title)}</div>
            ${snippet ? `<div class="small text-muted">${escapeHtml(snippet.slice(0, 140))}${snippet.length > 140 ? '...' : ''}</div>` : ''}
        </a>
    </div>`;
}

export function renderLinkPreviewHtml(preview, linkUrl) {
    const safeLink = safeUrl(linkUrl);
    if (!safeLink) return '';
    if (!preview) {
        return `<div class="px-3 pb-2"><a href="${escapeHtml(safeLink)}" target="_blank" rel="noopener noreferrer nofollow" class="d-inline-flex align-items-center gap-1 small text-primary text-decoration-none bg-soft border px-3 py-1 rounded-pill" data-stop-card="true"><i class="bi bi-box-arrow-up-right"></i> <span class="text-truncate" style="max-width:300px;">${escapeHtml(linkUrl)}</span></a></div>`;
    }
    const imgUrl = safeUrl(preview.image);
    return `
    <div class="px-3 pb-2" data-stop-card="true">
        <a href="${escapeHtml(safeLink)}" target="_blank" rel="noopener noreferrer nofollow" class="link-preview-card d-flex align-items-stretch text-decoration-none rounded-3 overflow-hidden">
            ${imgUrl ? `<img src="${escapeHtml(imgUrl)}" class="link-preview-img flex-shrink-0" loading="lazy" alt="">` : ''}
            <div class="p-2 p-md-3 flex-grow-1 min-w-0">
                <div class="text-muted text-uppercase" style="font-size:0.7rem;">${escapeHtml(preview.siteName || '')}</div>
                <div class="fw-semibold small text-truncate" style="color:var(--text-main);">${escapeHtml(preview.title || linkUrl)}</div>
                ${preview.description ? `<div class="text-muted text-truncate" style="font-size:0.78rem;">${escapeHtml(preview.description)}</div>` : ''}
            </div>
        </a>
    </div>`;
}

export function renderFlagBadges(post) {
    const badges = [];
    if (post.is_pinned) badges.push('<span class="badge rounded-pill badge-pinned"><i class="bi bi-pin-angle-fill me-1"></i>Sabit</span>');
    if (post.is_locked) badges.push('<span class="badge rounded-pill badge-locked"><i class="bi bi-lock-fill me-1"></i>Kilitli</span>');
    if (post.is_nsfw) badges.push('<span class="badge rounded-pill badge-nsfw">NSFW</span>');
    if (post.is_spoiler) badges.push('<span class="badge rounded-pill badge-spoiler">Spoiler</span>');
    if (post.is_oc) badges.push('<span class="badge rounded-pill badge-oc">OC</span>');
    if (post.flair) {
        const flairHref = post.community_name
            ? `/n/${encodeURIComponent(post.community_name)}?flair=${encodeURIComponent(post.flair)}`
            : `/search?flair=${encodeURIComponent(post.flair)}`;
        const hasBg = typeof post.flair_bg_color === 'string' && /^#[0-9a-f]{6}$/i.test(post.flair_bg_color);
        const hasFg = typeof post.flair_text_color === 'string' && /^#[0-9a-f]{6}$/i.test(post.flair_text_color);
        if (hasBg) {
            const fg = hasFg ? post.flair_text_color : '#ffffff';
            badges.push(`<a href="${flairHref}" class="badge rounded-pill text-decoration-none fw-semibold" style="background-color:${escapeHtml(post.flair_bg_color)};color:${escapeHtml(fg)};" data-stop-card="true">${escapeHtml(post.flair)}</a>`);
        } else {
            badges.push(`<a href="${flairHref}" class="badge rounded-pill bg-secondary-subtle text-secondary-emphasis border fw-medium text-decoration-none" data-stop-card="true">${escapeHtml(post.flair)}</a>`);
        }
    }
    return badges.join(' ');
}

export function renderPostCard(post, { viewMode = 'card' } = {}) {
    const currentUser = getCurrentUser();
    const isOwner = currentUser && currentUser.username === post.username;
    const avatar = safeUrl(post.avatar_url);
    const initial = escapeHtml((post.username || '?').charAt(0).toUpperCase());
    const editedHtml = post.is_edited ? '<span class="text-muted small fst-italic ms-1">(Düzenlendi)</span>' : '';
    const link = postUrl(post);

    const communityBadge = post.community_name
        ? `<a href="${communityUrl(post.community_name)}" class="badge rounded-pill text-decoration-none me-2" style="background-color:${escapeHtml(post.community_banner_color || '#4a76a8')}; color:#fff;" data-stop-card="true">n/${escapeHtml(post.community_name)}</a>`
        : '';

    const flagsHtml = renderFlagBadges(post);
    const upActive = post.user_vote === 1 ? 'active' : '';
    const downActive = post.user_vote === -1 ? 'active' : '';
    const voteStateClass = post.user_vote === 1 ? 'is-upvoted' : (post.user_vote === -1 ? 'is-downvoted' : '');
    const savedIconClass = post.is_saved ? 'bi-bookmark-fill' : 'bi-bookmark';
    const savedPillClass = post.is_saved ? 'is-saved' : '';
    const followIconClass = post.is_following ? 'bi-bell-fill' : 'bi-bell';
    const followPillClass = post.is_following ? 'is-following' : '';
    const followTitle = post.is_following ? 'Takip ediliyor (yeni yorumlarda bildirim)' : 'Gönderiyi takip et (yeni yorumlarda bildirim al)';
    const nsfwMode = getNsfwMode();
    const visitedClass = isPostVisited(post.id) ? 'is-visited' : '';
    const readMinutes = estimateReadingMinutes(post.content);
    const readTimeHtml = readMinutes > 0 ? `<span>&middot; ~${readMinutes} dk okuma</span>` : '';

    if (post.is_nsfw && nsfwMode === 'hide') {
        return `
        <article class="post-card post-card-nsfw-hidden p-3 d-flex align-items-center justify-content-between gap-2" data-post-id="${post.id}">
            <div class="d-flex align-items-center gap-2 small text-muted min-w-0">
                <span class="badge rounded-pill badge-nsfw">NSFW</span>
                <span class="text-truncate">Tercihiniz gereği akışta gizlendi${post.community_name ? ` (n/${escapeHtml(post.community_name)})` : ''}.</span>
            </div>
            <a href="${link}" class="btn btn-sm btn-soft rounded-pill px-3 flex-shrink-0">Göster</a>
        </article>`;
    }

    if (viewMode === 'compact') {
        const firstImg = (post.media || []).find((m) => m.type === 'image');
        const thumbUrl = firstImg ? safeUrl(firstImg.url) : safeUrl(post.link_preview?.image);
        const hideThumb = (post.is_nsfw && nsfwMode !== 'show') || post.is_spoiler;
        return `
        <article class="post-card post-card-compact p-2 px-3 d-flex align-items-center gap-3" data-post-id="${post.id}">
            <div class="vote-controls vote-controls-sm flex-shrink-0 ${voteStateClass}" data-stop-card="true">
                <button type="button" class="vote-btn upvote ${upActive}" data-action="vote" data-vote="1" data-post-id="${post.id}" aria-label="Yukarı Oy"><i class="bi bi-shift${upActive ? '-fill' : ''}"></i></button>
                <span class="vote-score" data-score-for="${post.id}">${post.score}</span>
                <button type="button" class="vote-btn downvote ${downActive}" data-action="vote" data-vote="-1" data-post-id="${post.id}" aria-label="Aşağı Oy"><i class="bi bi-shift${downActive ? '-fill' : ''} vote-arrow-down"></i></button>
            </div>
            ${thumbUrl && !hideThumb
                ? `<img src="${escapeHtml(thumbUrl)}" class="post-thumb rounded-2 flex-shrink-0" loading="lazy" alt="">`
                : `<div class="post-thumb post-thumb-icon rounded-2 flex-shrink-0"><i class="bi bi-${post.type === 'poll' ? 'bar-chart' : (post.type === 'link' ? 'link-45deg' : 'file-text')}"></i></div>`
            }
            <div class="flex-grow-1 min-w-0">
                <div class="d-flex align-items-center gap-1 flex-wrap mb-1 post-title-link">
                    ${communityBadge}
                    <a href="${link}" class="fw-bold text-decoration-none text-truncate ${visitedClass}" style="color:var(--text-main); max-width:100%;">${escapeHtml(post.title || 'Başlıksız Gönderi')}</a>
                    ${flagsHtml}
                </div>
                <div class="small text-muted d-flex align-items-center gap-2 flex-wrap">
                    <a href="${profileUrl(post.username)}" class="text-muted text-decoration-none" data-stop-card="true">u/${escapeHtml(post.username)}</a>
                    <span>&middot; ${formatRelativeTime(post.created_at)}</span>
                    ${readTimeHtml}
                    <a href="${link}#comments" class="text-muted text-decoration-none"><i class="bi bi-chat-text me-1"></i>${post.comment_count || 0}</a>
                </div>
            </div>
        </article>`;
    }

    const snippet = stripHtml(post.content || '');

    if (viewMode === 'classic') {
        const firstImg = parseMedia(post).find((m) => m.type === 'image');
        const thumbUrl = firstImg ? safeUrl(firstImg.url) : safeUrl(post.link_preview?.image);
        const hideThumb = (post.is_nsfw && nsfwMode !== 'show') || post.is_spoiler;
        return `
        <article class="post-card post-card-classic" data-post-id="${post.id}">
            <div class="classic-vote-rail ${voteStateClass}" data-stop-card="true">
                <button type="button" class="vote-btn upvote ${upActive}" data-action="vote" data-vote="1" data-post-id="${post.id}" aria-label="Yukarı Oy">
                    <i class="bi bi-shift${upActive ? '-fill' : ''}"></i>
                </button>
                <span class="vote-score" data-score-for="${post.id}">${post.score}</span>
                <button type="button" class="vote-btn downvote ${downActive}" data-action="vote" data-vote="-1" data-post-id="${post.id}" aria-label="Aşağı Oy">
                    <i class="bi bi-shift${downActive ? '-fill' : ''} vote-arrow-down"></i>
                </button>
            </div>
            <div class="flex-grow-1 min-w-0 p-3 d-flex align-items-start gap-3">
                ${thumbUrl && !hideThumb
                    ? `<img src="${escapeHtml(thumbUrl)}" class="classic-thumb d-none d-sm-block" loading="lazy" alt="">`
                    : `<div class="classic-thumb classic-thumb-icon d-none d-sm-flex"><i class="bi bi-${post.type === 'poll' ? 'bar-chart-fill' : (post.type === 'link' ? 'link-45deg' : 'file-richtext')}"></i></div>`
                }
                <div class="flex-grow-1 min-w-0">
                    <div class="small text-muted d-flex align-items-center gap-1 flex-wrap mb-1">
                        ${communityBadge}
                        <a href="${profileUrl(post.username)}" class="text-muted text-decoration-none fw-medium" data-stop-card="true">u/${escapeHtml(post.username)}</a>
                        <span>&middot; ${formatRelativeTime(post.created_at)} ${editedHtml}</span>
                        ${readTimeHtml}
                    </div>
                    <h6 class="fw-bold mb-1 post-title-link">
                        <a href="${link}" class="text-decoration-none ${visitedClass}">${escapeHtml(post.title || 'Başlıksız Gönderi')}</a>
                    </h6>
                    ${flagsHtml ? `<div class="d-flex flex-wrap gap-1 mb-1">${flagsHtml}</div>` : ''}
                    ${snippet ? `<p class="mb-2 post-snippet small">${escapeHtml(snippet.slice(0, 140))}${snippet.length > 140 ? '...' : ''}</p>` : ''}
                    <div class="d-flex align-items-center gap-2 flex-wrap mt-2" data-stop-card="true">
                        <a href="${link}#comments" class="action-pill action-pill-sm">
                            <i class="bi bi-chat-text"></i><span>${post.comment_count || 0} Yorum</span>
                        </a>
                        <span class="action-pill action-pill-sm action-pill-static" title="Ödüller">
                            <i class="bi bi-gift"></i><span>${post.award_count || 0}</span>
                        </span>
                        <button type="button" class="icon-pill ${followPillClass}" style="width:28px;height:28px;" data-action="follow-post" data-post-id="${post.id}" title="${followTitle}" aria-label="Gönderiyi Takip Et">
                            <i class="bi ${followIconClass}"></i>
                        </button>
                        <button type="button" class="icon-pill ${savedPillClass}" style="width:28px;height:28px;" data-action="save" data-post-id="${post.id}" title="Kaydet" aria-label="Kaydet">
                            <i class="bi ${savedIconClass}"></i>
                        </button>
                        <button type="button" class="icon-pill" style="width:28px;height:28px;" data-action="share" data-post-id="${post.id}" data-post-href="${link}" title="Bağlantıyı Kopyala" aria-label="Paylaş">
                            <i class="bi bi-share"></i>
                        </button>
                    </div>
                </div>
            </div>
        </article>`;
    }

    const snippetHtml = snippet
        ? `<p class="mb-2 post-snippet">${escapeHtml(snippet.slice(0, 260))}${snippet.length > 260 ? '...' : ''}</p>`
        : '';

    const bodyContentHtml = `
        ${renderLinkPreviewHtml(post.link_preview, post.link_url)}
        <div class="px-3">${snippetHtml}</div>
        ${renderCrosspostHtml(post.crosspost)}
        ${renderPollHtml(post.poll, post.id)}
        ${renderMediaGallery(post)}
    `;

    const needsBlur = (post.is_nsfw && nsfwMode !== 'show') || post.is_spoiler;
    const wrappedBody = needsBlur
        ? `<div class="spoiler-wrap" data-spoiler-wrap="${post.id}">
               <div class="spoiler-blur">${bodyContentHtml}</div>
               <button type="button" class="btn btn-soft btn-sm rounded-pill spoiler-reveal-btn" data-action="reveal-spoiler" data-post-id="${post.id}">
                   <i class="bi bi-eye me-1"></i>${post.is_nsfw ? 'NSFW İçeriği Göster' : 'Spoiler İçeriği Göster'}
               </button>
           </div>`
        : bodyContentHtml;

    return `
    <article class="post-card ${viewMode === 'classic' ? 'post-card-classic' : ''}" data-post-id="${post.id}">
        <div class="post-header justify-content-between gap-2">
            <div class="d-flex align-items-center gap-2 flex-wrap">
                ${avatar
                    ? `<img src="${escapeHtml(avatar)}" class="post-avatar object-fit-cover mb-0" alt="">`
                    : `<div class="post-avatar mb-0">${initial}</div>`
                }
                <div>
                    <div class="d-flex align-items-center flex-wrap">
                        ${communityBadge}
                        <a href="${profileUrl(post.username)}" class="username text-decoration-none small" data-stop-card="true">u/${escapeHtml(post.username)}</a>
                    </div>
                    <span class="time">${formatRelativeTime(post.created_at)} ${editedHtml} ${readTimeHtml}</span>
                </div>
            </div>
            <div class="dropdown" data-stop-card="true">
                <button type="button" class="btn btn-sm btn-link text-muted" data-bs-toggle="dropdown" aria-label="Seçenekler"><i class="bi bi-three-dots"></i></button>
                <ul class="dropdown-menu dropdown-menu-end shadow">
                    ${isOwner ? `
                        <li><a class="dropdown-item" href="/submit?edit=${post.id}"><i class="bi bi-pencil me-2"></i>Düzenle</a></li>
                        <li><button type="button" class="dropdown-item text-danger" data-action="delete" data-post-id="${post.id}"><i class="bi bi-trash me-2"></i>Sil</button></li>
                    ` : ''}
                    <li><a class="dropdown-item" href="/submit?crosspost=${post.id}"><i class="bi bi-repeat me-2"></i>Crosspost Yap</a></li>
                    ${currentUser ? `
                        <li><button type="button" class="dropdown-item" data-action="hide" data-post-id="${post.id}"><i class="bi bi-eye-slash me-2"></i>${post.is_hidden ? 'Gizlemeyi Kaldır' : 'Gönderiyi Gizle'}</button></li>
                        ${post.community_name ? `<li><button type="button" class="dropdown-item" data-action="mute-community" data-community="${escapeHtml(post.community_name)}"><i class="bi bi-volume-mute me-2"></i>n/${escapeHtml(post.community_name)} Sessize Al</button></li>` : ''}
                    ` : ''}
                    <li><button type="button" class="dropdown-item" data-action="report" data-post-id="${post.id}"><i class="bi bi-flag me-2"></i>Şikayet Et</button></li>
                </ul>
            </div>
        </div>

        <div class="px-3 pb-2">
            <h5 class="fw-bold mb-1 post-title-link">
                <a href="${link}" class="text-decoration-none ${visitedClass}">${escapeHtml(post.title || 'Başlıksız Gönderi')}</a>
            </h5>
            ${flagsHtml ? `<div class="d-flex flex-wrap gap-1 mt-1">${flagsHtml}</div>` : ''}
        </div>

        ${wrappedBody}

        <div class="post-footer justify-content-between align-items-center flex-wrap gap-2">
            <div class="d-flex align-items-center gap-2 flex-wrap">
                <div class="vote-controls ${voteStateClass}" data-stop-card="true">
                    <button type="button" class="vote-btn upvote ${upActive}" data-action="vote" data-vote="1" data-post-id="${post.id}" aria-label="Yukarı Oy">
                        <i class="bi bi-shift${upActive ? '-fill' : ''}"></i>
                    </button>
                    <span class="vote-score" data-score-for="${post.id}">${post.score}</span>
                    <button type="button" class="vote-btn downvote ${downActive}" data-action="vote" data-vote="-1" data-post-id="${post.id}" aria-label="Aşağı Oy">
                        <i class="bi bi-shift${downActive ? '-fill' : ''} vote-arrow-down"></i>
                    </button>
                </div>

                <a href="${link}#comments" class="action-pill">
                    <i class="bi bi-chat-text"></i><span>${post.comment_count || 0} Yorum</span>
                </a>

                <span class="action-pill action-pill-static d-none d-sm-inline-flex" title="Ödüller">
                    <i class="bi bi-gift"></i><span>${post.award_count || 0}</span>
                </span>
            </div>

            <div class="d-flex align-items-center gap-2" data-stop-card="true">
                <button type="button" class="icon-pill ${followPillClass}" data-action="follow-post" data-post-id="${post.id}" title="${followTitle}" aria-label="Gönderiyi Takip Et">
                    <i class="bi ${followIconClass}"></i>
                </button>
                <button type="button" class="icon-pill ${savedPillClass}" data-action="save" data-post-id="${post.id}" title="Kaydet" aria-label="Kaydet">
                    <i class="bi ${savedIconClass}"></i>
                </button>
                <button type="button" class="icon-pill" data-action="share" data-post-id="${post.id}" data-post-href="${link}" title="Bağlantıyı Kopyala" aria-label="Paylaş">
                    <i class="bi bi-share"></i>
                </button>
            </div>
        </div>
    </article>`;
}

export function attachPostListHandlers(container, { onDeleted, onChanged } = {}) {
    if (!container || container.dataset.handlersAttached) return;
    container.dataset.handlersAttached = '1';
    bindLightboxDelegation(container);

    const applyVoteUi = (card, postId, score, userVote) => {
        if (!card) return;
        const voteControls = card.querySelector('.vote-controls') || card.querySelector('.classic-vote-rail');
        const scoreEl = card.querySelector(`[data-score-for="${postId}"]`);
        const upBtn = card.querySelector('.vote-btn.upvote');
        const downBtn = card.querySelector('.vote-btn.downvote');
        if (scoreEl) scoreEl.textContent = String(score);
        if (voteControls) {
            voteControls.classList.toggle('is-upvoted', userVote === 1);
            voteControls.classList.toggle('is-downvoted', userVote === -1);
        }
        if (upBtn) {
            const active = userVote === 1;
            upBtn.classList.toggle('active', active);
            const icon = upBtn.querySelector('i');
            if (icon) icon.className = `bi bi-shift${active ? '-fill' : ''}`;
        }
        if (downBtn) {
            const active = userVote === -1;
            downBtn.classList.toggle('active', active);
            const icon = downBtn.querySelector('i');
            if (icon) icon.className = `bi bi-shift${active ? '-fill' : ''} vote-arrow-down`;
        }
    };

    const applySaveUi = (btn, saved) => {
        if (!btn) return;
        btn.classList.toggle('is-saved', Boolean(saved));
        const icon = btn.querySelector('i');
        if (icon) icon.className = saved ? 'bi bi-bookmark-fill' : 'bi bi-bookmark';
    };

    const applyFollowUi = (btn, following) => {
        if (!btn) return;
        btn.classList.toggle('is-following', Boolean(following));
        btn.title = following ? 'Takip ediliyor (yeni yorumlarda bildirim)' : 'Gönderiyi takip et (yeni yorumlarda bildirim al)';
        const icon = btn.querySelector('i');
        if (icon) icon.className = following ? 'bi bi-bell-fill' : 'bi bi-bell';
    };

    container.addEventListener('click', async (e) => {
        const actionBtn = e.target.closest('[data-action]');
        if (!actionBtn) {
            if (e.target.closest('[data-stop-card]') || e.target.closest('a, button, video, input')) return;
            const card = e.target.closest('.post-card[data-post-id]');
            if (card) {
                markPostVisited(card.dataset.postId);
                const titleLink = card.querySelector('.post-title-link a');
                window.location.href = titleLink ? titleLink.getAttribute('href') : `/comments/${card.dataset.postId}`;
            }
            return;
        }

        e.stopPropagation();
        const action = actionBtn.dataset.action;
        const postId = Number(actionBtn.dataset.postId);

        if (action === 'reveal-spoiler') {
            const wrap = actionBtn.closest('.spoiler-wrap');
            if (wrap) wrap.classList.add('spoiler-revealed');
            return;
        }

        if (action === 'share') {
            const rel = actionBtn.dataset.postHref || `/comments/${postId}`;
            const url = `${window.location.origin}${rel}`;
            const cardTitle = actionBtn.closest('.post-card')?.querySelector('.post-title-link a')?.textContent?.trim() || 'Needit';
            await shareUrlWithFallback({ title: cardTitle, url });
            return;
        }

        if (action === 'report') {
            openReportModal('post', postId);
            return;
        }

        if (action === 'poll-vote') {
            if (!requireAuthOrRedirect()) return;
            const optionId = Number(actionBtn.dataset.optionId);
            try {
                const res = await apiFetch(`/posts/${postId}/poll/vote`, {
                    method: 'POST',
                    body: { optionId }
                });
                const pollHost = container.querySelector(`[data-poll-for="${postId}"]`);
                if (pollHost && res.poll) {
                    pollHost.outerHTML = renderPollHtml(res.poll, postId);
                }
                showToast('Anket oyunuz kaydedildi!', 'success');
            } catch (err) {
                showToast(err.message || 'Oy verilemedi.', 'danger');
            }
            return;
        }

        if (action === 'vote') {
            if (!requireAuthOrRedirect()) return;
            if (actionBtn.dataset.busy === '1') return;
            const voteType = Number(actionBtn.dataset.vote);
            const card = actionBtn.closest('.post-card');
            const upBtn = card?.querySelector('.vote-btn.upvote');
            const downBtn = card?.querySelector('.vote-btn.downvote');
            const scoreEl = card?.querySelector(`[data-score-for="${postId}"]`);

            const prevVote = upBtn?.classList.contains('active') ? 1 : (downBtn?.classList.contains('active') ? -1 : 0);
            const prevScore = Number(scoreEl?.textContent || 0);
            const nextVote = prevVote === voteType ? 0 : voteType;
            const nextScore = prevScore + (nextVote - prevVote);

            actionBtn.dataset.busy = '1';
            applyVoteUi(card, postId, nextScore, nextVote);
            try {
                const res = await apiFetch(`/posts/${postId}/vote`, {
                    method: 'POST',
                    body: { voteType }
                });
                applyVoteUi(card, postId, res.score, res.user_vote);
            } catch (err) {
                applyVoteUi(card, postId, prevScore, prevVote);
                showToast(err.message || 'Oy verilemedi.', 'danger');
            } finally {
                delete actionBtn.dataset.busy;
            }
            return;
        }

        if (action === 'follow-post') {
            if (!requireAuthOrRedirect()) return;
            if (actionBtn.dataset.busy === '1') return;
            const wasFollowing = actionBtn.classList.contains('is-following');
            actionBtn.dataset.busy = '1';
            applyFollowUi(actionBtn, !wasFollowing);
            try {
                const res = await apiFetch(`/posts/${postId}/follow`, { method: 'POST' });
                applyFollowUi(actionBtn, Boolean(res.following));
                showToast(
                    res.following
                        ? 'Gönderi takip edildi. Yeni yorumlarda bildirim alacaksın.'
                        : 'Gönderi takibi bırakıldı.',
                    res.following ? 'success' : 'info'
                );
            } catch (err) {
                applyFollowUi(actionBtn, wasFollowing);
                showToast(err.message || 'İşlem başarısız.', 'danger');
            } finally {
                delete actionBtn.dataset.busy;
            }
            return;
        }

        if (action === 'save') {
            if (!requireAuthOrRedirect()) return;
            if (actionBtn.dataset.busy === '1') return;
            const wasSaved = actionBtn.classList.contains('is-saved');
            const optimisticSaved = !wasSaved;

            actionBtn.dataset.busy = '1';
            applySaveUi(actionBtn, optimisticSaved);
            try {
                const res = await apiFetch(`/posts/${postId}/save`, { method: 'POST' });
                applySaveUi(actionBtn, Boolean(res.saved));
                if (res.saved) {
                    showToast('Gönderi kaydedildi.', 'success');
                } else {
                    showToast('Kayıtlılardan çıkarıldı.', 'info', {
                        actionLabel: 'Geri Al',
                        onAction: async () => {
                            try {
                                const undoRes = await apiFetch(`/posts/${postId}/save`, { method: 'POST' });
                                if (actionBtn.isConnected) applySaveUi(actionBtn, Boolean(undoRes.saved));
                                showToast('Gönderi tekrar kaydedildi.', 'success');
                            } catch (undoErr) {
                                showToast(undoErr.message || 'Geri alınamadı.', 'danger');
                            }
                        }
                    });
                }
            } catch (err) {
                applySaveUi(actionBtn, wasSaved);
                showToast(err.message || 'İşlem başarısız.', 'danger');
            } finally {
                delete actionBtn.dataset.busy;
            }
            return;
        }

        if (action === 'hide') {
            if (!requireAuthOrRedirect()) return;
            const card = actionBtn.closest('.post-card');
            const cardParent = card?.parentNode;
            const cardNextSibling = card?.nextSibling;
            try {
                const res = await apiFetch(`/posts/${postId}/hide`, { method: 'POST' });
                if (res.hidden && !window.location.pathname.startsWith('/u/')) {
                    card?.remove();
                    showToast('Gönderi gizlendi.', 'info', {
                        actionLabel: 'Geri Al',
                        onAction: async () => {
                            try {
                                await apiFetch(`/posts/${postId}/hide`, { method: 'POST' });
                                if (cardParent && card && !card.isConnected) {
                                    const ref = cardNextSibling && cardNextSibling.parentNode === cardParent ? cardNextSibling : null;
                                    cardParent.insertBefore(card, ref);
                                }
                                showToast('Gönderi geri getirildi.', 'success');
                            } catch (undoErr) {
                                showToast(undoErr.message || 'Geri alınamadı.', 'danger');
                            }
                        }
                    });
                } else {
                    showToast(res.hidden ? 'Gönderi gizlendi.' : 'Gönderi tekrar görünür yapıldı.', 'success');
                    if (onChanged) onChanged();
                }
            } catch (err) {
                showToast(err.message || 'İşlem başarısız.', 'danger');
            }
            return;
        }

        if (action === 'mute-community') {
            if (!requireAuthOrRedirect()) return;
            const commName = actionBtn.dataset.community;
            try {
                const res = await apiFetch(`/communities/${encodeURIComponent(commName)}/mute`, { method: 'POST' });
                showToast(res.muted ? `n/${commName} sessize alındı.` : `n/${commName} sesi açıldı.`, 'success');
                if (onChanged) onChanged();
            } catch (err) {
                showToast(err.message || 'İşlem başarısız.', 'danger');
            }
            return;
        }

        if (action === 'delete') {
            if (!requireAuthOrRedirect()) return;
            const confirmed = await confirmDialog({
                title: 'Gönderiyi Sil',
                message: 'Bu gönderiyi kalıcı olarak silmek istediğinize emin misiniz?',
                confirmLabel: 'Sil',
                variant: 'danger'
            });
            if (!confirmed) return;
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
