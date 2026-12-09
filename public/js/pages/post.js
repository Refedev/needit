import { apiFetch } from '../api.js';
import { initAuth, getCurrentUser, refreshCurrentUser, requireAuthOrRedirect } from '../state.js';
import { renderNavbar } from '../navbar.js';
import { initRealtime, onSocketEvent, emitSocketEvent } from '../dm.js';
import {
    renderMediaGallery,
    openReportModal,
    renderPollHtml,
    renderCrosspostHtml,
    renderLinkPreviewHtml,
    renderFlagBadges,
    estimateReadingMinutes,
    shareUrlWithFallback
} from '../postCard.js';
import { getNsfwMode } from '../theme.js';
import { escapeHtml, sanitizeRichHtml, safeUrl, formatFullDate, formatRelativeTime, renderIcon } from '../sanitize.js';
import { showToast } from '../toast.js';
import { parsePostIdFromLocation, communityUrl, profileUrl, postUrl } from '../routes.js';
import { renderCommentMarkdown } from '../markdown.js';
import { confirmDialog } from '../confirm.js';
import { bindLightboxDelegation } from '../lightbox.js';
import { recordRecentPost } from '../recent.js';

const postId = parsePostIdFromLocation();
if (!postId) window.location.href = '/';

let currentPost = null;
let awardCatalog = { awards: [], exclusiveAwards: [] };
let commentSort = 'best';
let pendingLiveComments = 0;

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

function countDescendants(node) {
    if (!node.replies || !node.replies.length) return 0;
    return node.replies.reduce((sum, r) => sum + 1 + countDescendants(r), 0);
}

function renderCommentNode(c, depth = 0) {
    if (depth >= 4 && !c._expanded) {
        const count = 1 + countDescendants(c);
        const rawJson = escapeHtml(JSON.stringify(c));
        return `
        <div class="ms-3 ms-md-4 ps-3 comment-thread-line mb-2">
            <button type="button" class="btn btn-sm btn-soft rounded-pill px-3 py-1 small" data-comment-action="expand-branch" data-branch-depth="${depth}" data-branch-node="${rawJson}">
                <i class="bi bi-arrows-expand me-1"></i>Devamını gör (${count} yanıt daha) →
            </button>
        </div>`;
    }

    const me = getCurrentUser();
    const isDeleted = Boolean(c.is_deleted);
    const isBlocked = Boolean(c.is_blocked_author);
    const isOwner = !isDeleted && !isBlocked && me && me.username === c.username;
    const canDelete = !isDeleted && (isOwner || (currentPost && currentPost.is_moderator));
    const avatar = !isDeleted && !isBlocked ? safeUrl(c.avatar_url) : '';
    const initial = escapeHtml((c.username || '?').charAt(0).toUpperCase());
    const edited = c.is_edited ? '<span class="text-muted small fst-italic ms-1">(Düzenlendi)</span>' : '';
    const upActive = c.user_vote === 1 ? 'active' : '';
    const downActive = c.user_vote === -1 ? 'active' : '';
    const voteStateClass = c.user_vote === 1 ? 'is-upvoted' : (c.user_vote === -1 ? 'is-downvoted' : '');
    const replyTotal = countDescendants(c);

    let commentMediaHtml = '';
    if (!isDeleted && !isBlocked && c.media_url) {
        commentMediaHtml = renderMediaGallery({ id: `c-${c.id}`, media_url: c.media_url, type: 'image' }, { isDetail: false });
    }

    const isOpAuthor = !isDeleted && !isBlocked && Boolean(c.is_op || (currentPost && c.username === currentPost.username));
    const isModAuthor = !isDeleted && !isBlocked && (c.author_role === 'admin' || c.author_role === 'moderator');
    const opBadgeHtml = isOpAuthor ? '<span class="badge rounded-pill badge-op">OP</span>' : '';
    const modBadgeHtml = isModAuthor ? '<span class="badge rounded-pill badge-mod"><i class="bi bi-shield-fill me-1" aria-hidden="true"></i>MOD</span>' : '';
    const authorFlairHtml = !isDeleted && !isBlocked && c.author_flair
        ? `<span class="badge rounded-pill bg-soft text-muted border fw-medium" style="font-size:0.68rem;">${escapeHtml(c.author_flair)}</span>`
        : '';

    const childrenHtml = c.replies && c.replies.length
        ? `<div class="comment-children mt-2">${c.replies.map((r) => renderCommentNode(r, depth + 1)).join('')}</div>`
        : '';

    const deletedNotice = isDeleted
        ? (c.deleted_by === 'moderator' ? '[moderatör tarafından kaldırıldı]' : '[silindi]')
        : '[engellenen kullanıcı yorumu]';

    return `
    <div class="comment-thread-node ${depth > 0 ? 'ms-3 ms-md-4 ps-3 comment-thread-line' : ''}" id="comment-${c.id}" data-comment-id="${c.id}">
        <div class="comment-item ${isDeleted || isBlocked ? 'comment-deleted' : ''}">
            <div class="d-flex align-items-center justify-content-between gap-2 mb-2">
                <div class="d-flex align-items-center gap-2">
                    ${isDeleted || isBlocked
                        ? `<div class="post-avatar mb-0" style="width:26px;height:26px;font-size:0.75rem;opacity:0.5;">?</div><span class="text-muted small fw-semibold">${escapeHtml(c.username)}</span>`
                        : `${avatar
                            ? `<img src="${escapeHtml(avatar)}" class="rounded-circle object-fit-cover" style="width:26px;height:26px;" alt="">`
                            : `<div class="post-avatar mb-0" style="width:26px;height:26px;font-size:0.75rem;">${initial}</div>`
                          }
                          <a href="${profileUrl(c.username)}" class="username small text-decoration-none">u/${escapeHtml(c.username)}</a>
                          ${opBadgeHtml}
                          ${modBadgeHtml}
                          ${authorFlairHtml}`
                    }
                    <span class="text-muted small" title="${formatFullDate(c.created_at)}">${formatRelativeTime(c.created_at)} ${edited}</span>
                </div>
                <div class="d-flex align-items-center gap-1">
                    <button type="button" class="btn btn-sm btn-link text-muted py-0 px-1 text-decoration-none" data-comment-action="toggle-collapse" data-reply-count="${replyTotal}" data-comment-id="${c.id}" title="Daralt / Genişlet">[−]</button>
                    ${!isDeleted && !isBlocked ? `
                    <div class="dropdown">
                        <button type="button" class="btn btn-sm btn-link text-muted py-0 px-1" data-bs-toggle="dropdown"><i class="bi bi-three-dots"></i></button>
                        <ul class="dropdown-menu dropdown-menu-end shadow">
                            ${isOwner ? `<li><button type="button" class="dropdown-item" data-comment-action="edit" data-comment-id="${c.id}"><i class="bi bi-pencil me-2"></i>Düzenle</button></li>` : ''}
                            ${canDelete ? `<li><button type="button" class="dropdown-item text-danger" data-comment-action="delete" data-comment-id="${c.id}"><i class="bi bi-trash me-2"></i>Sil</button></li>` : ''}
                            <li><button type="button" class="dropdown-item" data-comment-action="report" data-comment-id="${c.id}"><i class="bi bi-flag me-2"></i>Şikayet Et</button></li>
                        </ul>
                    </div>` : ''}
                </div>
            </div>

            <div class="comment-body-wrap">
                ${isDeleted || isBlocked
                    ? `<div class="text-muted fst-italic small mb-1">${deletedNotice}</div>`
                    : `<div class="comment-text mb-2" data-raw-content="${escapeHtml(c.content)}">${renderCommentMarkdown(c.content)}</div>
                       ${commentMediaHtml}
                       <div class="d-flex align-items-center gap-2 mt-2">
                           <div class="vote-controls vote-controls-sm ${voteStateClass}">
                               <button type="button" class="vote-btn upvote py-0 px-2 fs-6 ${upActive}" data-comment-action="vote" data-vote="1" data-comment-id="${c.id}" aria-label="Yorumu Beğen">
                                   <i class="bi bi-shift${upActive ? '-fill' : ''}"></i>
                               </button>
                               <span class="vote-score small" data-comment-score="${c.id}">${c.score}</span>
                               <button type="button" class="vote-btn downvote py-0 px-2 fs-6 ${downActive}" data-comment-action="vote" data-vote="-1" data-comment-id="${c.id}" aria-label="Yorumu Beğenme">
                                   <i class="bi bi-shift${downActive ? '-fill' : ''} vote-arrow-down"></i>
                               </button>
                           </div>
                           ${!currentPost?.is_locked ? `
                           <button type="button" class="action-pill action-pill-sm" data-comment-action="reply" data-comment-id="${c.id}">
                               <i class="bi bi-reply"></i><span>Yanıtla</span>
                           </button>` : ''}
                           <button type="button" class="action-pill action-pill-sm" data-comment-action="permalink" data-comment-id="${c.id}" title="Yorum bağlantısını kopyala">
                               <i class="bi bi-link-45deg" aria-hidden="true"></i><span>Bağlantı</span>
                           </button>
                       </div>
                       <div class="reply-box mt-2 d-none" id="reply-box-${c.id}">
                           <form class="reply-form d-flex gap-2" data-parent-id="${c.id}">
                               <input type="text" class="form-control form-control-sm rounded-pill bg-soft" placeholder="Yanıtını yaz (Markdown, u/bahsetme destekli)..." maxlength="5000" required>
                               <button type="submit" class="btn btn-sm btn-primary rounded-pill px-3">Gönder</button>
                               <button type="button" class="btn btn-sm btn-soft rounded-pill px-3" data-comment-action="cancel-reply" data-comment-id="${c.id}">İptal</button>
                           </form>
                       </div>`
                }
            </div>
        </div>
        ${childrenHtml}
    </div>`;
}

async function loadComments() {
    const list = document.getElementById('comments-list');
    if (!list) return;
    pendingLiveComments = 0;
    document.getElementById('liveCommentsBanner')?.classList.add('d-none');
    try {
        const flat = await apiFetch(`/comments/${postId}?sort=${commentSort}`);
        if (!flat.length) {
            list.innerHTML = '<div class="text-center text-muted py-4"><div class="empty-state-icon"><i class="bi bi-chat-square-text" aria-hidden="true"></i></div><p class="mb-0 small fw-medium">Henüz yorum yok. İlk yorumu sen yap!</p></div>';
            document.getElementById('nextThreadBtn')?.classList.add('d-none');
            return;
        }
        const tree = buildCommentTree(flat);
        list.innerHTML = tree.map((node) => renderCommentNode(node, 0)).join('');
        ensureNextThreadButton(tree.length >= 3);
        applyCommentSearchFilter();
        highlightTargetComment();
    } catch {
        list.innerHTML = '<div class="alert alert-danger">Yorumlar yüklenemedi.</div>';
    }
}

function initReadingProgressBar() {
    let bar = document.getElementById('readingProgressBar');
    if (!bar) {
        document.body.insertAdjacentHTML('afterbegin', '<div id="readingProgressBar" class="reading-progress-bar" aria-hidden="true"></div>');
        bar = document.getElementById('readingProgressBar');
    }
    const update = () => {
        if (!bar) return;
        const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
        const pct = maxScroll > 0 ? Math.min(100, Math.max(0, (window.scrollY / maxScroll) * 100)) : 0;
        bar.style.width = `${pct.toFixed(1)}%`;
    };
    if (!window.__needitReadingProgressBound) {
        window.__needitReadingProgressBound = true;
        window.addEventListener('scroll', update, { passive: true });
        window.addEventListener('resize', update, { passive: true });
    }
    update();
}

function applyCommentSearchFilter() {
    const input = document.getElementById('commentSearchInput');
    const list = document.getElementById('comments-list');
    const emptyEl = document.getElementById('commentSearchEmpty');
    if (!list) return;
    const q = (input?.value || '').trim().toLowerCase();
    const nodes = Array.from(list.querySelectorAll('.comment-thread-node'));
    if (!nodes.length) {
        emptyEl?.classList.add('d-none');
        return;
    }
    if (!q) {
        nodes.forEach((n) => n.classList.remove('d-none'));
        emptyEl?.classList.add('d-none');
        return;
    }

    let visibleCount = 0;
    nodes.forEach((n) => n.classList.add('d-none'));
    nodes.forEach((n) => {
        const text = (n.querySelector('.comment-item')?.textContent || '').toLowerCase();
        if (text.includes(q)) {
            visibleCount += 1;
            let cur = n;
            while (cur && cur.classList && cur.classList.contains('comment-thread-node')) {
                cur.classList.remove('d-none');
                cur = cur.parentElement?.closest('.comment-thread-node');
            }
        }
    });
    emptyEl?.classList.toggle('d-none', visibleCount > 0);
}

function highlightTargetComment() {
    const m = window.location.hash.match(/^#comment-(\d+)$/);
    if (!m) return;
    const target = document.getElementById(`comment-${m[1]}`);
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const item = target.querySelector('.comment-item') || target;
    item.classList.add('comment-permalink-highlight');
    setTimeout(() => item.classList.remove('comment-permalink-highlight'), 2600);
}

function ensureNextThreadButton(visible) {
    let btn = document.getElementById('nextThreadBtn');
    if (!btn && visible) {
        document.body.insertAdjacentHTML('beforeend', `
            <button type="button" id="nextThreadBtn" class="btn btn-sm btn-soft next-thread-btn" title="Sonraki Ana Yorum" aria-label="Sonraki Ana Yorum">
                <i class="bi bi-chevron-double-down" aria-hidden="true"></i>
                <span class="d-none d-sm-inline">Sonraki Yorum</span>
            </button>
        `);
        btn = document.getElementById('nextThreadBtn');
        btn?.addEventListener('click', () => {
            const roots = Array.from(document.querySelectorAll('#comments-list > .comment-thread-node'));
            if (!roots.length) return;
            const threshold = 92;
            const next = roots.find((el) => el.getBoundingClientRect().top > threshold) || roots[0];
            next.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
    }
    if (btn) {
        btn.classList.toggle('d-none', !visible);
    }
}

function renderAwardsStrip(awards) {
    if (!awards || !awards.length) return '';
    return awards.map((a) => {
        const tier = escapeHtml(a.tier || 'gold');
        return `<span class="award-badge award-badge--${tier}" title="${escapeHtml(a.award_type)}">${renderIcon(a.icon || 'bi-trophy-fill')} <span>${a.count}</span></span>`;
    }).join('');
}

async function loadPost() {
    const container = document.getElementById('singlePostContainer');
    try {
        const post = await apiFetch(`/posts/${postId}`);
        currentPost = post;
        recordRecentPost(post);
        document.title = `${post.title || 'Gönderi Detayı'} — Needit`;

        const me = getCurrentUser();
        const isOwner = me && me.username === post.username;
        const canDelete = isOwner || post.is_moderator;
        const avatar = safeUrl(post.avatar_url);
        const initial = escapeHtml(post.username.charAt(0).toUpperCase());
        const editedHtml = post.is_edited ? '<span class="text-muted small fst-italic ms-1">(Düzenlendi)</span>' : '';
        const communityBadge = post.community_name
            ? `<a href="${communityUrl(post.community_name)}" class="badge rounded-pill text-decoration-none me-2" style="background-color:${escapeHtml(post.community_banner_color || '#4a76a8')}; color:#fff;">n/${escapeHtml(post.community_name)}</a>`
            : '';
        const flagsHtml = renderFlagBadges(post);

        const upActive = post.user_vote === 1 ? 'active' : '';
        const downActive = post.user_vote === -1 ? 'active' : '';
        const voteStateClass = post.user_vote === 1 ? 'is-upvoted' : (post.user_vote === -1 ? 'is-downvoted' : '');
        const savedIconClass = post.is_saved ? 'bi-bookmark-fill' : 'bi-bookmark';
        const savedPillClass = post.is_saved ? 'is-saved' : '';
        const followIconClass = post.is_following ? 'bi-bell-fill' : 'bi-bell';
        const followPillClass = post.is_following ? 'is-following' : '';
        const followLabel = post.is_following ? 'Takip Ediliyor' : 'Takip Et';

        const removedBanner = post.is_removed
            ? `<div class="alert alert-warning mx-3 mb-2 small"><i class="bi bi-shield-exclamation me-1"></i>Bu gönderi moderatör tarafından kaldırılmıştır. (${escapeHtml(post.removed_reason || '')})</div>`
            : '';

        const lockedBanner = post.is_locked
            ? `<div class="alert alert-secondary small mb-3"><i class="bi bi-lock-fill me-1"></i>Bu gönderide yeni yorumlar moderatör tarafından kilitlenmiştir.</div>`
            : '';

        const detailBody = `
            ${renderLinkPreviewHtml(post.link_preview, post.link_url)}
            ${post.content ? `<div class="post-content ql-editor px-3">${sanitizeRichHtml(post.content)}</div>` : ''}
            ${renderCrosspostHtml(post.crosspost)}
            ${renderPollHtml(post.poll, post.id)}
            ${renderMediaGallery(post, { isDetail: true })}
        `;

        const needsBlur = (post.is_nsfw && getNsfwMode() !== 'show') || post.is_spoiler;
        const readMinutes = estimateReadingMinutes(post.content);
        const readTimeSpan = readMinutes > 0 ? `<span>&middot; ~${readMinutes} dk okuma</span>` : '';
        const wrappedDetailBody = needsBlur
            ? `<div class="spoiler-wrap" data-spoiler-wrap="${post.id}">
                   <div class="spoiler-blur">${detailBody}</div>
                   <button type="button" class="btn btn-soft btn-sm rounded-pill spoiler-reveal-btn" id="revealDetailSpoilerBtn">
                       <i class="bi bi-eye me-1"></i>${post.is_nsfw ? 'NSFW İçeriği Göster' : 'Spoiler İçeriği Göster'}
                   </button>
               </div>`
            : detailBody;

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
                            <a href="${profileUrl(post.username)}" class="username text-decoration-none">u/${escapeHtml(post.username)}</a>
                            <span class="karma-pill ms-2">${post.user_karma} Karma</span>
                        </div>
                        <span class="time" title="${formatFullDate(post.created_at)}">${formatFullDate(post.created_at)} ${editedHtml} ${readTimeSpan}</span>
                    </div>
                </div>
                <div class="dropdown">
                    <button type="button" class="btn btn-sm btn-link text-muted" data-bs-toggle="dropdown"><i class="bi bi-three-dots"></i></button>
                    <ul class="dropdown-menu dropdown-menu-end shadow">
                        ${isOwner ? `<li><a class="dropdown-item" href="/submit?edit=${post.id}"><i class="bi bi-pencil me-2"></i>Düzenle</a></li>` : ''}
                        <li><a class="dropdown-item" href="/submit?crosspost=${post.id}"><i class="bi bi-repeat me-2"></i>Crosspost Yap</a></li>
                        ${post.is_moderator ? `
                            <li><hr class="dropdown-divider"></li>
                            <li><button type="button" class="dropdown-item" id="modPinBtn"><i class="bi bi-pin-angle me-2"></i>${post.is_pinned ? 'Sabitlemeyi Kaldır' : 'Topluluğa Sabitle'}</button></li>
                            <li><button type="button" class="dropdown-item" id="modLockBtn"><i class="bi bi-lock me-2"></i>${post.is_locked ? 'Kilidi Aç' : 'Yorumları Kilitle'}</button></li>
                            <li><button type="button" class="dropdown-item text-warning" id="modRemoveBtn"><i class="bi bi-shield-x me-2"></i>${post.is_removed ? 'Geri Yükle' : 'Moderatör Olarak Kaldır'}</button></li>
                        ` : ''}
                        ${canDelete ? `<li><button type="button" class="dropdown-item text-danger" id="deleteSinglePostBtn"><i class="bi bi-trash me-2"></i>Sil</button></li>` : ''}
                        <li><button type="button" class="dropdown-item" id="reportSinglePostBtn"><i class="bi bi-flag me-2"></i>Şikayet Et</button></li>
                    </ul>
                </div>
            </div>

            <div class="px-3 pb-2">
                <h3 class="fw-bold mb-1">${escapeHtml(post.title || 'Başlıksız Gönderi')}</h3>
                ${flagsHtml ? `<div class="d-flex flex-wrap gap-1 mt-1">${flagsHtml}</div>` : ''}
            </div>
            ${removedBanner}
            ${wrappedDetailBody}

            <div class="post-footer d-flex align-items-center flex-wrap gap-2">
                <div class="vote-controls ${voteStateClass}" id="singleVoteControls">
                    <button type="button" class="vote-btn upvote ${upActive}" id="singleUpvoteBtn" aria-label="Yukarı Oy">
                        <i class="bi bi-shift${upActive ? '-fill' : ''}"></i>
                    </button>
                    <span class="vote-score" id="singlePostScore">${post.score}</span>
                    <button type="button" class="vote-btn downvote ${downActive}" id="singleDownvoteBtn" aria-label="Aşağı Oy">
                        <i class="bi bi-shift${downActive ? '-fill' : ''} vote-arrow-down"></i>
                    </button>
                </div>

                <button type="button" class="action-pill action-pill-award" id="openAwardModalBtn">
                    <i class="bi bi-gift"></i><span>Ödül Ver</span>
                </button>
                <button type="button" class="action-pill ${followPillClass}" id="followSinglePostBtn" title="${post.is_following ? 'Yeni yorum bildirimlerini kapat' : 'Yeni yorumlarda bildirim al'}" aria-label="Gönderiyi Takip Et">
                    <i class="bi ${followIconClass}"></i><span>${followLabel}</span>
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
                    <div class="d-flex align-items-center gap-2 flex-wrap">
                        <input type="search" id="commentSearchInput" class="form-control form-control-sm rounded-pill bg-soft" style="max-width: 210px;" placeholder="Yorumlarda ara...">
                        <select id="commentSortSelect" class="form-select form-select-sm w-auto rounded-pill bg-soft">
                            <option value="best">En İyi</option>
                            <option value="new">En Yeni</option>
                            <option value="old">En Eski</option>
                            <option value="controversial">Tartışmalı</option>
                        </select>
                    </div>
                </div>

                ${lockedBanner}

                ${!post.is_locked && !post.is_removed ? `
                <form id="topCommentForm" class="mb-4">
                    <div class="md-editor-wrap position-relative mb-2">
                        <div class="md-toolbar">
                            <div class="d-flex align-items-center gap-1">
                                <button type="button" class="md-toolbar-btn" data-md-fmt="bold" title="Kalın (**metin**)" aria-label="Kalın"><i class="bi bi-type-bold" aria-hidden="true"></i></button>
                                <button type="button" class="md-toolbar-btn" data-md-fmt="italic" title="İtalik (*metin*)" aria-label="İtalik"><i class="bi bi-type-italic" aria-hidden="true"></i></button>
                                <button type="button" class="md-toolbar-btn" data-md-fmt="code" title="Satır İçi Kod (\`kod\`)" aria-label="Kod"><i class="bi bi-code" aria-hidden="true"></i></button>
                                <button type="button" class="md-toolbar-btn" data-md-fmt="quote" title="Alıntı (> metin)" aria-label="Alıntı"><i class="bi bi-quote" aria-hidden="true"></i></button>
                                <button type="button" class="md-toolbar-btn" data-md-fmt="link" title="Bağlantı" aria-label="Bağlantı"><i class="bi bi-link-45deg" aria-hidden="true"></i></button>
                            </div>
                            <div class="btn-group btn-group-sm" role="group" aria-label="Editör Modu">
                                <button type="button" class="btn btn-soft py-0 px-2 active" data-comment-tab="write">Yaz</button>
                                <button type="button" class="btn btn-soft py-0 px-2" data-comment-tab="preview">Önizle</button>
                            </div>
                        </div>
                        <textarea id="comment-input" class="form-control bg-soft rounded-bottom md-editor-input" rows="3" placeholder="Düşüncelerini paylaş... (u/kullanıcı veya n/topluluk etiketleyebilirsin)" maxlength="5000"></textarea>
                        <div id="commentPreviewBox" class="md-preview-box d-none"></div>
                        <div id="mentionAcMenu" class="mention-ac-menu d-none" role="listbox"></div>
                    </div>
                    <div class="d-flex justify-content-between align-items-center gap-2 flex-wrap">
                        <div class="d-flex align-items-center gap-2 flex-wrap">
                            <input type="file" id="commentMediaInput" class="form-control form-control-sm w-auto bg-soft" accept="image/*">
                        </div>
                        <button type="submit" class="btn btn-primary rounded-pill px-4 fw-semibold ms-auto">Yorum Gönder</button>
                    </div>
                </form>` : ''}

                <button type="button" id="liveCommentsBanner" class="live-comments-banner d-none">
                    <i class="bi bi-arrow-clockwise" aria-hidden="true"></i>
                    <span id="liveCommentsText">Yeni yorum var — Göster</span>
                </button>

                <div id="commentSearchEmpty" class="text-center text-muted small py-3 d-none">Aramanızla eşleşen yorum bulunamadı.</div>
                <div id="comments-list">
                    <div class="text-center text-muted small py-3">Yorumlar yükleniyor...</div>
                </div>
            </div>
        </section>`;

        bindLightboxDelegation(container);
        bindPostDetailHandlers();
        initReadingProgressBar();
        emitSocketEvent('join_post', Number(postId));
        window.addEventListener('pagehide', () => emitSocketEvent('leave_post', Number(postId)));
        document.getElementById('liveCommentsBanner')?.addEventListener('click', () => loadComments());
        loadComments();
    } catch {
        container.innerHTML = '<div class="alert alert-danger rounded-4">Gönderi bulunamadı veya silinmiş.</div>';
    }
}

function bindPostDetailHandlers() {
    document.getElementById('revealDetailSpoilerBtn')?.addEventListener('click', (e) => {
        e.currentTarget.closest('.spoiler-wrap')?.classList.add('spoiler-revealed');
    });

    document.getElementById('singlePostContainer')?.addEventListener('click', async (e) => {
        const pollBtn = e.target.closest('[data-action="poll-vote"]');
        if (!pollBtn) return;
        if (!requireAuthOrRedirect()) return;
        const optionId = Number(pollBtn.dataset.optionId);
        try {
            const res = await apiFetch(`/posts/${postId}/poll/vote`, { method: 'POST', body: { optionId } });
            const pollHost = document.querySelector(`[data-poll-for="${postId}"]`);
            if (pollHost && res.poll) pollHost.outerHTML = renderPollHtml(res.poll, postId);
            showToast('Anket oyunuz kaydedildi!', 'success');
        } catch (err) {
            showToast(err.message || 'Oy verilemedi.', 'danger');
        }
    });

    const applySingleVoteUi = (score, userVote) => {
        document.getElementById('singlePostScore').textContent = String(score);
        const voteControls = document.getElementById('singleVoteControls');
        const up = document.getElementById('singleUpvoteBtn');
        const down = document.getElementById('singleDownvoteBtn');
        voteControls?.classList.toggle('is-upvoted', userVote === 1);
        voteControls?.classList.toggle('is-downvoted', userVote === -1);
        up.classList.toggle('active', userVote === 1);
        up.querySelector('i').className = `bi bi-shift${userVote === 1 ? '-fill' : ''}`;
        down.classList.toggle('active', userVote === -1);
        down.querySelector('i').className = `bi bi-shift${userVote === -1 ? '-fill' : ''} vote-arrow-down`;
    };

    const handleVote = async (voteType) => {
        if (!requireAuthOrRedirect()) return;
        const up = document.getElementById('singleUpvoteBtn');
        const down = document.getElementById('singleDownvoteBtn');
        const scoreEl = document.getElementById('singlePostScore');
        if (up?.dataset.busy === '1') return;

        const prevVote = up?.classList.contains('active') ? 1 : (down?.classList.contains('active') ? -1 : 0);
        const prevScore = Number(scoreEl?.textContent || 0);
        const nextVote = prevVote === voteType ? 0 : voteType;
        const nextScore = prevScore + (nextVote - prevVote);

        if (up) up.dataset.busy = '1';
        applySingleVoteUi(nextScore, nextVote);
        try {
            const res = await apiFetch(`/posts/${postId}/vote`, {
                method: 'POST',
                body: { voteType }
            });
            applySingleVoteUi(res.score, res.user_vote);
        } catch (err) {
            applySingleVoteUi(prevScore, prevVote);
            showToast(err.message || 'Oy verilemedi.', 'danger');
        } finally {
            if (up) delete up.dataset.busy;
        }
    };

    document.getElementById('singleUpvoteBtn')?.addEventListener('click', () => handleVote(1));
    document.getElementById('singleDownvoteBtn')?.addEventListener('click', () => handleVote(-1));

    const applySingleFollowUi = (btn, following) => {
        if (!btn) return;
        btn.classList.toggle('is-following', Boolean(following));
        btn.title = following ? 'Yeni yorum bildirimlerini kapat' : 'Yeni yorumlarda bildirim al';
        const icon = btn.querySelector('i');
        if (icon) icon.className = following ? 'bi bi-bell-fill' : 'bi bi-bell';
        const label = btn.querySelector('span');
        if (label) label.textContent = following ? 'Takip Ediliyor' : 'Takip Et';
    };

    document.getElementById('followSinglePostBtn')?.addEventListener('click', async (e) => {
        if (!requireAuthOrRedirect()) return;
        const btn = e.currentTarget;
        if (btn.dataset.busy === '1') return;
        const wasFollowing = btn.classList.contains('is-following');
        btn.dataset.busy = '1';
        applySingleFollowUi(btn, !wasFollowing);
        try {
            const res = await apiFetch(`/posts/${postId}/follow`, { method: 'POST' });
            applySingleFollowUi(btn, Boolean(res.following));
            if (currentPost) currentPost.is_following = Boolean(res.following);
            showToast(
                res.following
                    ? 'Gönderi takip edildi. Yeni yorumlarda bildirim alacaksın.'
                    : 'Gönderi takibi bırakıldı.',
                res.following ? 'success' : 'info'
            );
        } catch (err) {
            applySingleFollowUi(btn, wasFollowing);
            showToast(err.message || 'İşlem başarısız.', 'danger');
        } finally {
            delete btn.dataset.busy;
        }
    });

    const applySingleSaveUi = (btn, saved) => {
        if (!btn) return;
        btn.classList.toggle('is-saved', Boolean(saved));
        const icon = btn.querySelector('i');
        if (icon) icon.className = saved ? 'bi bi-bookmark-fill' : 'bi bi-bookmark';
    };

    document.getElementById('saveSinglePostBtn')?.addEventListener('click', async (e) => {
        if (!requireAuthOrRedirect()) return;
        const btn = e.currentTarget;
        if (btn.dataset.busy === '1') return;
        const wasSaved = btn.classList.contains('is-saved');
        btn.dataset.busy = '1';
        applySingleSaveUi(btn, !wasSaved);
        try {
            const res = await apiFetch(`/posts/${postId}/save`, { method: 'POST' });
            applySingleSaveUi(btn, Boolean(res.saved));
            if (res.saved) {
                showToast('Gönderi kaydedildi.', 'success');
            } else {
                showToast('Kayıtlılardan çıkarıldı.', 'info', {
                    actionLabel: 'Geri Al',
                    onAction: async () => {
                        try {
                            const undo = await apiFetch(`/posts/${postId}/save`, { method: 'POST' });
                            applySingleSaveUi(btn, Boolean(undo.saved));
                            showToast('Gönderi tekrar kaydedildi.', 'success');
                        } catch (undoErr) {
                            showToast(undoErr.message || 'Geri alınamadı.', 'danger');
                        }
                    }
                });
            }
        } catch (err) {
            applySingleSaveUi(btn, wasSaved);
            showToast(err.message, 'danger');
        } finally {
            delete btn.dataset.busy;
        }
    });

    document.getElementById('shareSinglePostBtn')?.addEventListener('click', async () => {
        const canonical = currentPost ? `${window.location.origin}${postUrl(currentPost)}` : window.location.href;
        await shareUrlWithFallback({ title: currentPost?.title || 'Needit', url: canonical });
    });

    document.getElementById('reportSinglePostBtn')?.addEventListener('click', () => openReportModal('post', Number(postId)));

    document.getElementById('deleteSinglePostBtn')?.addEventListener('click', async () => {
        const confirmed = await confirmDialog({
            title: 'Gönderiyi Sil',
            message: 'Bu gönderiyi kalıcı olarak silmek istediğinize emin misiniz?',
            confirmLabel: 'Sil',
            variant: 'danger'
        });
        if (!confirmed) return;
        try {
            await apiFetch(`/posts/${postId}`, { method: 'DELETE' });
            window.location.href = '/';
        } catch (err) {
            showToast(err.message || 'Silinemedi.', 'danger');
        }
    });

    document.getElementById('modPinBtn')?.addEventListener('click', async () => {
        try {
            const res = await apiFetch(`/posts/${postId}/pin`, { method: 'POST' });
            showToast(res.is_pinned ? 'Gönderi sabitlendi.' : 'Sabitleme kaldırıldı.', 'success');
            loadPost();
        } catch (err) {
            showToast(err.message, 'danger');
        }
    });

    document.getElementById('modLockBtn')?.addEventListener('click', async () => {
        try {
            const res = await apiFetch(`/posts/${postId}/lock`, { method: 'POST' });
            showToast(res.is_locked ? 'Yorumlar kilitlendi.' : 'Yorum kilidi açıldı.', 'success');
            loadPost();
        } catch (err) {
            showToast(err.message, 'danger');
        }
    });

    document.getElementById('modRemoveBtn')?.addEventListener('click', async () => {
        const restore = Boolean(currentPost?.is_removed);
        try {
            await apiFetch(`/posts/${postId}/remove`, {
                method: 'POST',
                body: { restore, reason: 'Moderatör kararı' }
            });
            showToast(restore ? 'Gönderi geri yüklendi.' : 'Gönderi kaldırıldı.', 'success');
            loadPost();
        } catch (err) {
            showToast(err.message, 'danger');
        }
    });

    document.getElementById('openAwardModalBtn')?.addEventListener('click', openAwardModal);

    document.getElementById('commentSortSelect')?.addEventListener('change', (e) => {
        commentSort = e.target.value;
        loadComments();
    });

    document.getElementById('commentSearchInput')?.addEventListener('input', applyCommentSearchFilter);

    const topCommentForm = document.getElementById('topCommentForm');
    const commentInputEl = document.getElementById('comment-input');
    const commentPreviewEl = document.getElementById('commentPreviewBox');
    const mentionAcEl = document.getElementById('mentionAcMenu');
    const commentDraftKey = `needit_comment_draft_${postId}`;
    let commentDraftTimer = null;

    if (commentInputEl) {
        try {
            const savedDraft = localStorage.getItem(commentDraftKey);
            if (savedDraft && !commentInputEl.value) {
                commentInputEl.value = savedDraft;
            }
        } catch {
            // ignore storage errors
        }
        commentInputEl.addEventListener('input', () => {
            clearTimeout(commentDraftTimer);
            commentDraftTimer = setTimeout(() => {
                try {
                    if (commentInputEl.value.trim()) {
                        localStorage.setItem(commentDraftKey, commentInputEl.value);
                    } else {
                        localStorage.removeItem(commentDraftKey);
                    }
                } catch {
                    // ignore
                }
            }, 300);
        });
        commentInputEl.addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                topCommentForm?.requestSubmit();
            }
        });
    }

    const applyMdFormat = (kind) => {
        if (!commentInputEl) return;
        if (commentPreviewEl && !commentPreviewEl.classList.contains('d-none')) {
            topCommentForm?.querySelector('[data-comment-tab="write"]')?.click();
        }
        const start = commentInputEl.selectionStart || 0;
        const end = commentInputEl.selectionEnd || 0;
        const val = commentInputEl.value;
        const selected = val.slice(start, end) || 'metin';
        let replacement = selected;
        if (kind === 'bold') replacement = `**${selected}**`;
        else if (kind === 'italic') replacement = `*${selected}*`;
        else if (kind === 'code') replacement = `\`${selected}\``;
        else if (kind === 'quote') replacement = `\n> ${selected}`;
        else if (kind === 'link') replacement = `[${selected}](https://)`;

        commentInputEl.value = val.slice(0, start) + replacement + val.slice(end);
        commentInputEl.focus();
        commentInputEl.setSelectionRange(start, start + replacement.length);
    };

    topCommentForm?.addEventListener('click', (e) => {
        const fmtBtn = e.target.closest('[data-md-fmt]');
        if (fmtBtn) {
            applyMdFormat(fmtBtn.dataset.mdFmt);
            return;
        }
        const tabBtn = e.target.closest('[data-comment-tab]');
        if (tabBtn && commentInputEl && commentPreviewEl) {
            const isPreview = tabBtn.dataset.commentTab === 'preview';
            topCommentForm.querySelectorAll('[data-comment-tab]').forEach((b) => {
                b.classList.toggle('active', b === tabBtn);
            });
            commentInputEl.classList.toggle('d-none', isPreview);
            commentPreviewEl.classList.toggle('d-none', !isPreview);
            if (isPreview) {
                const raw = commentInputEl.value.trim();
                commentPreviewEl.innerHTML = raw
                    ? renderCommentMarkdown(raw)
                    : '<span class="text-muted small">Önizlenecek metin yok.</span>';
                mentionAcEl?.classList.add('d-none');
            }
        }
    });

    // u/ and n/ mention autocomplete
    let acTimer = null;
    let acSeq = 0;
    let acMatch = null;
    const hideMentionMenu = () => {
        if (!mentionAcEl) return;
        mentionAcEl.classList.add('d-none');
        mentionAcEl.innerHTML = '';
        acMatch = null;
    };
    const insertMentionChoice = (prefix, name) => {
        if (!commentInputEl || !acMatch) return;
        const val = commentInputEl.value;
        const before = val.slice(0, acMatch.tokenStart);
        const after = val.slice(acMatch.cursor);
        const token = `${prefix}/${name} `;
        commentInputEl.value = before + token + after;
        const nextPos = before.length + token.length;
        commentInputEl.focus();
        commentInputEl.setSelectionRange(nextPos, nextPos);
        hideMentionMenu();
    };

    commentInputEl?.addEventListener('input', () => {
        if (!mentionAcEl) return;
        const cursor = commentInputEl.selectionStart || 0;
        const slice = commentInputEl.value.slice(0, cursor);
        const m = slice.match(/(?:^|\s)([un])\/([a-zA-Z0-9_]{1,20})$/);
        clearTimeout(acTimer);
        if (!m) {
            hideMentionMenu();
            return;
        }
        const prefix = m[1].toLowerCase();
        const query = m[2];
        const tokenStart = cursor - (query.length + 2);
        acMatch = { prefix, query, tokenStart, cursor };

        acTimer = setTimeout(async () => {
            const seq = ++acSeq;
            try {
                const rows = prefix === 'u'
                    ? await apiFetch(`/users/search?q=${encodeURIComponent(query)}&limit=5`)
                    : await apiFetch(`/communities?q=${encodeURIComponent(query)}&limit=5`);
                if (seq !== acSeq || !acMatch) return;
                if (!Array.isArray(rows) || !rows.length) {
                    hideMentionMenu();
                    return;
                }
                mentionAcEl.innerHTML = rows.map((item, idx) => {
                    const label = prefix === 'u' ? item.username : item.name;
                    const meta = prefix === 'u' ? `${item.karma ?? 0} Karma` : `${item.member_count ?? 0} üye`;
                    return `
                    <button type="button" class="mention-ac-item ${idx === 0 ? 'active' : ''}" data-ac-name="${escapeHtml(label)}">
                        <span class="fw-semibold">${prefix}/${escapeHtml(label)}</span>
                        <span class="text-muted small">${meta}</span>
                    </button>`;
                }).join('');
                mentionAcEl.classList.remove('d-none');
            } catch {
                hideMentionMenu();
            }
        }, 180);
    });

    commentInputEl?.addEventListener('keydown', (e) => {
        if (!mentionAcEl || mentionAcEl.classList.contains('d-none')) return;
        const items = Array.from(mentionAcEl.querySelectorAll('.mention-ac-item'));
        if (!items.length) return;
        const cur = items.findIndex((el) => el.classList.contains('active'));
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            items.forEach((el) => el.classList.remove('active'));
            items[(cur + 1) % items.length].classList.add('active');
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            items.forEach((el) => el.classList.remove('active'));
            items[(cur - 1 + items.length) % items.length].classList.add('active');
        } else if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault();
            const chosen = items[Math.max(0, cur)];
            if (chosen && acMatch) insertMentionChoice(acMatch.prefix, chosen.dataset.acName);
        } else if (e.key === 'Escape') {
            hideMentionMenu();
        }
    });

    mentionAcEl?.addEventListener('click', (e) => {
        const item = e.target.closest('.mention-ac-item');
        if (item && acMatch) {
            insertMentionChoice(acMatch.prefix, item.dataset.acName);
        }
    });

    topCommentForm?.addEventListener('submit', async (e) => {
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
            try {
                localStorage.removeItem(commentDraftKey);
            } catch {
                // ignore
            }
            if (commentPreviewEl) {
                commentPreviewEl.innerHTML = '';
                topCommentForm.querySelector('[data-comment-tab="write"]')?.click();
            }
            hideMentionMenu();
            if (fileInput) fileInput.value = '';
            loadComments();
            showToast('Yorumunuz eklendi.', 'success');
        } catch (err) {
            showToast(err.message || 'Yorum gönderilemedi.', 'danger');
        }
    });

    const commentsList = document.getElementById('comments-list');
    commentsList?.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            const form = e.target.closest('form');
            if (form) {
                e.preventDefault();
                form.requestSubmit();
            }
        }
    });

    commentsList?.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-comment-action]');
        if (!btn) return;

        const action = btn.dataset.commentAction;
        const cid = Number(btn.dataset.commentId);

        if (action === 'permalink') {
            const canonical = currentPost
                ? `${window.location.origin}${postUrl(currentPost)}#comment-${cid}`
                : `${window.location.origin}/comments/${postId}#comment-${cid}`;
            await shareUrlWithFallback({ title: currentPost?.title || 'Needit Yorumu', url: canonical });
            return;
        }

        if (action === 'expand-branch') {
            try {
                const node = JSON.parse(btn.dataset.branchNode);
                const depth = Number(btn.dataset.branchDepth) || 4;
                node._expanded = true;
                btn.parentElement.outerHTML = renderCommentNode(node, depth);
            } catch {
                // ignore malformed branch
            }
            return;
        }

        if (action === 'toggle-collapse') {
            const node = btn.closest('.comment-thread-node');
            const bodyWrap = node?.querySelector('.comment-body-wrap');
            const children = node?.querySelector('.comment-children');
            const collapsed = bodyWrap?.classList.toggle('d-none');
            if (children) children.classList.toggle('d-none', collapsed);
            const rCount = Number(btn.dataset.replyCount || 0);
            btn.textContent = collapsed ? `[+] (${rCount + 1})` : '[−]';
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
            if (btn.dataset.busy === '1') return;
            const voteType = Number(btn.dataset.vote);
            const node = btn.closest('.comment-item');
            const voteControls = node.querySelector('.vote-controls');
            const up = node.querySelector('.vote-btn.upvote');
            const down = node.querySelector('.vote-btn.downvote');
            const scoreEl = node.querySelector(`[data-comment-score="${cid}"]`);

            const applyCommentVoteUi = (score, userVote) => {
                if (scoreEl) scoreEl.textContent = String(score);
                voteControls?.classList.toggle('is-upvoted', userVote === 1);
                voteControls?.classList.toggle('is-downvoted', userVote === -1);
                up.classList.toggle('active', userVote === 1);
                up.querySelector('i').className = `bi bi-shift${userVote === 1 ? '-fill' : ''}`;
                down.classList.toggle('active', userVote === -1);
                down.querySelector('i').className = `bi bi-shift${userVote === -1 ? '-fill' : ''} vote-arrow-down`;
            };

            const prevVote = up?.classList.contains('active') ? 1 : (down?.classList.contains('active') ? -1 : 0);
            const prevScore = Number(scoreEl?.textContent || 0);
            const nextVote = prevVote === voteType ? 0 : voteType;
            const nextScore = prevScore + (nextVote - prevVote);

            btn.dataset.busy = '1';
            applyCommentVoteUi(nextScore, nextVote);
            try {
                const res = await apiFetch(`/comments/${cid}/vote`, {
                    method: 'POST',
                    body: { voteType }
                });
                applyCommentVoteUi(res.score, res.user_vote);
            } catch (err) {
                applyCommentVoteUi(prevScore, prevVote);
                showToast(err.message || 'Oy verilemedi.', 'danger');
            } finally {
                delete btn.dataset.busy;
            }
            return;
        }

        if (action === 'delete') {
            const confirmed = await confirmDialog({
                title: 'Yorumu Sil',
                message: 'Yorumu silmek istediğinize emin misiniz? Alt yanıtlar korunacaktır.',
                confirmLabel: 'Sil',
                variant: 'danger'
            });
            if (!confirmed) return;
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
            const currentText = textEl.dataset.rawContent || textEl.textContent;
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

    const coinBalanceEl = document.getElementById('modalCoinBalance');
    if (coinBalanceEl) coinBalanceEl.textContent = String(me?.coins ?? 0);

    const catalogEl = document.getElementById('awardCatalogRow');
    if (catalogEl && awardCatalog.awards.length) {
        catalogEl.innerHTML = awardCatalog.awards.map((a) => `
            <div class="col-4">
                <button type="button" class="btn award-option-card w-100 p-3" data-give-award="${escapeHtml(a.type)}" data-use-inv="false" title="${escapeHtml(a.description)}">
                    <div class="award-medallion award-medallion--${escapeHtml(a.tier || 'gold')}">${renderIcon(a.icon)}</div>
                    <div class="fw-bold mt-1">${escapeHtml(a.type)}</div>
                    <div class="small text-muted d-inline-flex align-items-center gap-1 mt-1"><i class="bi bi-coin text-warning" aria-hidden="true"></i> ${a.cost} Coin</div>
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
                const tierCls = info?.tier ? ` trophy-pill--${escapeHtml(info.tier)}` : '';
                return `<span class="trophy-pill${tierCls} me-1 mb-1">${renderIcon(info?.icon || 'bi-patch-check-fill')} <span>${escapeHtml(name)}</span></span>`;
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
            <button type="button" class="btn btn-sm btn-outline-success rounded-pill mb-1 me-1 d-inline-flex align-items-center gap-1" data-give-award="${escapeHtml(i.award_type)}" data-use-inv="true">
                ${renderIcon(i.icon || 'bi-trophy-fill')} <span>${escapeHtml(i.award_type)} Gönder (Sahipsin: ${i.count})</span>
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

    onSocketEvent('new_comment', (data) => {
        if (!data || Number(data.post_id) !== Number(postId)) return;
        const me = getCurrentUser();
        if (me && Number(data.user_id) === Number(me.id)) return;
        pendingLiveComments += 1;
        const banner = document.getElementById('liveCommentsBanner');
        const textEl = document.getElementById('liveCommentsText');
        if (banner && textEl) {
            textEl.textContent = `${pendingLiveComments} yeni yorum — Göster`;
            banner.classList.remove('d-none');
        }
    });

    try {
        awardCatalog = await apiFetch('/posts/awards/catalog', { auth: false });
    } catch {
        awardCatalog = { awards: [], exclusiveAwards: [] };
    }

    await loadPost();
})();
