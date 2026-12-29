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

const MAX_INITIAL_DEPTH = 5;

let currentPost = null;
let awardCatalog = { awards: [], exclusiveAwards: [] };
let commentSort = 'best';
let pendingLiveComments = 0;
let latestFlatComments = [];
let latestCommentMap = new Map();
const expandedBranchIds = new Set();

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

    latestCommentMap = map;
    return roots;
}

function expandAncestorsOf(commentId, flatComments) {
    const targetId = Number(commentId);
    if (!targetId || !Array.isArray(flatComments) || !flatComments.length) return;
    const parentLookup = new Map();
    flatComments.forEach((c) => parentLookup.set(Number(c.id), c.parent_id ? Number(c.parent_id) : null));
    const visited = new Set();
    let cur = targetId;
    while (cur && parentLookup.has(cur) && !visited.has(cur)) {
        visited.add(cur);
        expandedBranchIds.add(cur);
        cur = parentLookup.get(cur);
    }
}

function renderCommentsSkeleton() {
    const row = (nested = false) => `
        <div class="comment-skeleton-row ${nested ? 'comment-skeleton-row--nested' : ''}" aria-hidden="true">
            <div class="skeleton-circle" style="width:28px;height:28px;"></div>
            <div class="flex-grow-1 min-w-0">
                <div class="skeleton-line w-25 mb-2" style="height:10px;"></div>
                <div class="skeleton-line w-75 mb-2"></div>
                <div class="skeleton-line w-50" style="height:10px;"></div>
            </div>
        </div>`;
    return `${row(false)}${row(true)}${row(false)}`;
}

function countDescendants(node) {
    if (!node.replies || !node.replies.length) return 0;
    return node.replies.reduce((sum, r) => sum + 1 + countDescendants(r), 0);
}

function renderCommentNode(c, depth = 0) {
    if (depth >= MAX_INITIAL_DEPTH && !expandedBranchIds.has(c.id)) {
        const count = 1 + countDescendants(c);
        return `
        <div class="comment-thread-node is-reply is-branch-stub" data-branch-stub-id="${c.id}">
            <button type="button" class="comment-expand-branch-btn" data-comment-action="expand-branch" data-branch-id="${c.id}" data-branch-depth="${depth}">
                <i class="bi bi-plus-circle" aria-hidden="true"></i>
                <span>Devamını gör (${count} yanıt daha)</span>
            </button>
        </div>`;
    }

    const me = getCurrentUser();
    const isDeleted = Boolean(c.is_deleted);
    const isBlocked = Boolean(c.is_blocked_author);
    const isOwner = !isDeleted && !isBlocked && me && me.username === c.username;
    const canDelete = !isDeleted && (isOwner || (currentPost && currentPost.is_moderator));
    const canReply = !isDeleted && !isBlocked && !currentPost?.is_locked && !currentPost?.is_removed;
    const avatar = !isDeleted && !isBlocked ? safeUrl(c.avatar_url) : '';
    const initial = escapeHtml((c.username || '?').charAt(0).toUpperCase());
    const edited = c.is_edited ? '<span class="comment-edited-tag">(Düzenlendi)</span>' : '';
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
        ? `<span class="badge rounded-pill bg-soft text-muted border fw-medium comment-flair-badge">${escapeHtml(c.author_flair)}</span>`
        : '';

    const childrenHtml = c.replies && c.replies.length
        ? `<div class="comment-children">${c.replies.map((r) => renderCommentNode(r, depth + 1)).join('')}</div>`
        : '';

    const deletedNotice = isDeleted
        ? (c.deleted_by === 'moderator' ? '[moderatör tarafından kaldırıldı]' : '[silindi]')
        : '[engellenen kullanıcı yorumu]';

    const avatarHtml = isDeleted || isBlocked
        ? `<div class="comment-avatar comment-avatar--muted" aria-hidden="true">?</div>`
        : (avatar
            ? `<a href="${profileUrl(c.username)}" class="comment-avatar-link" aria-label="u/${escapeHtml(c.username)}"><img src="${escapeHtml(avatar)}" class="comment-avatar-img" alt=""></a>`
            : `<a href="${profileUrl(c.username)}" class="comment-avatar-link" aria-label="u/${escapeHtml(c.username)}"><div class="comment-avatar">${initial}</div></a>`);

    const collapsedLabel = replyTotal > 0 ? `${replyTotal + 1} yorum gizlendi` : 'Yorum gizlendi';

    return `
    <div class="comment-thread-node ${depth > 0 ? 'is-reply' : 'is-root'}" id="comment-${c.id}" data-comment-id="${c.id}" data-depth="${depth}">
        <div class="comment-thread-row">
            <div class="comment-gutter">
                <div class="comment-avatar-wrap">${avatarHtml}</div>
                <button type="button" class="comment-rail-btn" data-comment-action="toggle-collapse" data-comment-id="${c.id}" data-reply-count="${replyTotal}" title="Yorum dalını daralt / genişlet" aria-label="Yorum dalını daralt / genişlet" aria-expanded="true">
                    <span class="comment-rail-line" aria-hidden="true"></span>
                </button>
            </div>
            <div class="comment-main">
                <div class="comment-item ${isDeleted || isBlocked ? 'comment-deleted' : ''}">
                    <div class="comment-header">
                        <div class="comment-author-meta">
                            <button type="button" class="comment-collapsed-expand-btn" data-comment-action="toggle-collapse" data-comment-id="${c.id}" aria-label="Yorumu genişlet">
                                <i class="bi bi-plus-circle" aria-hidden="true"></i>
                            </button>
                            ${isDeleted || isBlocked
                                ? `<span class="text-muted small fw-semibold">${escapeHtml(c.username)}</span>`
                                : `<a href="${profileUrl(c.username)}" class="username comment-author-link">u/${escapeHtml(c.username)}</a>
                                   ${opBadgeHtml}
                                   ${modBadgeHtml}
                                   ${authorFlairHtml}`
                            }
                            <span class="comment-meta-dot" aria-hidden="true">&middot;</span>
                            <span class="comment-time" title="${formatFullDate(c.created_at)}">${formatRelativeTime(c.created_at)} ${edited}</span>
                            <button type="button" class="comment-collapsed-chip" data-comment-action="toggle-collapse" data-comment-id="${c.id}">${collapsedLabel}</button>
                        </div>
                        <div class="comment-header-actions">
                            <button type="button" class="comment-meta-btn" data-comment-action="toggle-collapse" data-reply-count="${replyTotal}" data-comment-id="${c.id}" title="Daralt / Genişlet" aria-label="Daralt / Genişlet">
                                <i class="bi bi-dash-lg" aria-hidden="true"></i>
                            </button>
                            ${!isDeleted && !isBlocked ? `
                            <div class="dropdown">
                                <button type="button" class="comment-meta-btn" data-bs-toggle="dropdown" aria-label="Yorum seçenekleri"><i class="bi bi-three-dots" aria-hidden="true"></i></button>
                                <ul class="dropdown-menu dropdown-menu-end shadow">
                                    ${isOwner ? `<li><button type="button" class="dropdown-item" data-comment-action="edit" data-comment-id="${c.id}"><i class="bi bi-pencil me-2" aria-hidden="true"></i>Düzenle</button></li>` : ''}
                                    ${canDelete ? `<li><button type="button" class="dropdown-item text-danger" data-comment-action="delete" data-comment-id="${c.id}"><i class="bi bi-trash me-2" aria-hidden="true"></i>Sil</button></li>` : ''}
                                    <li><button type="button" class="dropdown-item" data-comment-action="report" data-comment-id="${c.id}"><i class="bi bi-flag me-2" aria-hidden="true"></i>Şikayet Et</button></li>
                                </ul>
                            </div>` : ''}
                        </div>
                    </div>

                    <div class="comment-body-wrap">
                        ${isDeleted || isBlocked
                            ? `<div class="text-muted fst-italic small py-1">${deletedNotice}</div>`
                            : `<div class="comment-text" data-raw-content="${escapeHtml(c.content)}">${renderCommentMarkdown(c.content)}</div>
                               ${commentMediaHtml}
                               <div class="comment-actions-row">
                                   <div class="vote-controls vote-controls-sm ${voteStateClass}">
                                       <button type="button" class="vote-btn upvote py-0 px-2 fs-6 ${upActive}" data-comment-action="vote" data-vote="1" data-comment-id="${c.id}" aria-label="Yorumu Beğen">
                                           <i class="bi bi-shift${upActive ? '-fill' : ''}" aria-hidden="true"></i>
                                       </button>
                                       <span class="vote-score small" data-comment-score="${c.id}">${c.score}</span>
                                       <button type="button" class="vote-btn downvote py-0 px-2 fs-6 ${downActive}" data-comment-action="vote" data-vote="-1" data-comment-id="${c.id}" aria-label="Yorumu Beğenme">
                                           <i class="bi bi-shift${downActive ? '-fill' : ''} vote-arrow-down" aria-hidden="true"></i>
                                       </button>
                                   </div>
                                   ${canReply ? `
                                   <button type="button" class="comment-action-btn" data-comment-action="reply" data-comment-id="${c.id}">
                                       <i class="bi bi-reply" aria-hidden="true"></i><span>Yanıtla</span>
                                   </button>` : ''}
                                   <button type="button" class="comment-action-btn" data-comment-action="permalink" data-comment-id="${c.id}" title="Yorum bağlantısını kopyala">
                                       <i class="bi bi-link-45deg" aria-hidden="true"></i><span>Bağlantı</span>
                                   </button>
                                   ${replyTotal > 0 ? `
                                   <button type="button" class="comment-action-btn comment-replies-toggle" data-comment-action="toggle-collapse" data-comment-id="${c.id}" title="Alt yanıtları daralt">
                                       <i class="bi bi-diagram-2" aria-hidden="true"></i><span>${replyTotal} yanıt</span>
                                   </button>` : ''}
                               </div>
                               ${canReply ? `
                               <div class="reply-box d-none" id="reply-box-${c.id}">
                                   <form class="reply-form" data-parent-id="${c.id}">
                                       <div class="reply-form-header">
                                           <span><i class="bi bi-reply-fill me-1" aria-hidden="true"></i><strong>u/${escapeHtml(c.username)}</strong> yorumuna yanıt ver</span>
                                       </div>
                                       <textarea class="form-control reply-textarea" rows="2" placeholder="Yanıtını yaz... (Markdown, u/kullanıcı destekli)" maxlength="5000"></textarea>
                                       <div class="reply-media-preview d-none"></div>
                                       <div class="reply-form-footer">
                                           <div class="d-flex align-items-center gap-2">
                                               <input type="file" class="d-none reply-media-input" accept="image/*">
                                               <button type="button" class="action-pill action-pill-sm reply-media-pick-btn" data-comment-action="pick-reply-media" data-comment-id="${c.id}" title="Görsel ekle">
                                                   <i class="bi bi-image" aria-hidden="true"></i><span class="d-none d-sm-inline">Görsel</span>
                                               </button>
                                               <span class="comment-shortcut-hint d-none d-md-inline">Ctrl + Enter</span>
                                           </div>
                                           <div class="d-flex align-items-center gap-2">
                                               <button type="button" class="btn btn-sm btn-soft rounded-pill px-3" data-comment-action="cancel-reply" data-comment-id="${c.id}">İptal</button>
                                               <button type="submit" class="btn btn-sm btn-primary rounded-pill px-3 fw-semibold reply-submit-btn">Yanıtla</button>
                                           </div>
                                       </div>
                                   </form>
                               </div>` : ''}`
                        }
                    </div>
                </div>
                ${childrenHtml}
            </div>
        </div>
    </div>`;
}

async function loadComments(options = {}) {
    const { highlightId = null } = options;
    const list = document.getElementById('comments-list');
    if (!list) return;
    pendingLiveComments = 0;
    document.getElementById('liveCommentsBanner')?.classList.add('d-none');
    try {
        const flat = await apiFetch(`/comments/${postId}?sort=${commentSort}`);
        latestFlatComments = Array.isArray(flat) ? flat : [];

        const activeCount = latestFlatComments.filter((c) => !c.is_deleted).length;
        const badgeEl = document.getElementById('commentsCountBadge');
        if (badgeEl) badgeEl.textContent = String(activeCount);
        if (currentPost) currentPost.comment_count = activeCount;

        if (!latestFlatComments.length) {
            latestCommentMap = new Map();
            list.innerHTML = '<div class="text-center text-muted py-4"><div class="empty-state-icon"><i class="bi bi-chat-square-text" aria-hidden="true"></i></div><p class="mb-0 small fw-medium">Henüz yorum yok. İlk yorumu sen yap!</p></div>';
            document.getElementById('nextThreadBtn')?.classList.add('d-none');
            return;
        }

        const hashMatch = window.location.hash.match(/^#comment-(\d+)$/);
        const targetId = highlightId || (hashMatch ? Number(hashMatch[1]) : null);
        if (targetId) {
            expandAncestorsOf(targetId, latestFlatComments);
        }

        const tree = buildCommentTree(latestFlatComments);
        list.innerHTML = tree.map((node) => renderCommentNode(node, 0)).join('');
        ensureNextThreadButton(tree.length >= 3);
        applyCommentSearchFilter();
        highlightTargetComment(highlightId);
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
        const itemEl = n.querySelector(':scope > .comment-thread-row > .comment-main > .comment-item');
        const text = (itemEl?.textContent || '').toLowerCase();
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

function highlightTargetComment(explicitId = null) {
    let targetId = explicitId ? Number(explicitId) : null;
    if (!targetId) {
        const m = window.location.hash.match(/^#comment-(\d+)$/);
        if (m) targetId = Number(m[1]);
    }
    if (!targetId) return;
    const target = document.getElementById(`comment-${targetId}`);
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const item = target.querySelector(':scope > .comment-thread-row > .comment-main > .comment-item') || target;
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
                <h1 class="h3 fw-bold mb-1">${escapeHtml(post.title || 'Başlıksız Gönderi')}</h1>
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
                <div class="comments-header-bar mb-3">
                    <h2 class="h5 fw-bold mb-0 d-flex align-items-center gap-2">
                        <span>Yorumlar</span>
                        <span id="commentsCountBadge" class="comments-count-pill">${post.comment_count || 0}</span>
                    </h2>
                    <div class="comments-header-controls">
                        <div class="comments-search-wrap">
                            <i class="bi bi-search" aria-hidden="true"></i>
                            <input type="search" id="commentSearchInput" class="form-control form-control-sm comments-search-input" placeholder="Yorumlarda ara..." aria-label="Yorumlarda ara">
                        </div>
                        <select id="commentSortSelect" class="form-select form-select-sm comments-sort-select" aria-label="Yorum sıralama">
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
                    <div class="comment-composer-shell position-relative">
                        <div class="comment-composer-toolbar">
                            <div class="d-flex align-items-center gap-1 flex-wrap">
                                <button type="button" class="md-toolbar-btn" data-md-fmt="bold" title="Kalın (**metin**)" aria-label="Kalın"><i class="bi bi-type-bold" aria-hidden="true"></i></button>
                                <button type="button" class="md-toolbar-btn" data-md-fmt="italic" title="İtalik (*metin*)" aria-label="İtalik"><i class="bi bi-type-italic" aria-hidden="true"></i></button>
                                <button type="button" class="md-toolbar-btn" data-md-fmt="code" title="Satır İçi Kod (\`kod\`)" aria-label="Kod"><i class="bi bi-code" aria-hidden="true"></i></button>
                                <button type="button" class="md-toolbar-btn" data-md-fmt="quote" title="Alıntı (> metin)" aria-label="Alıntı"><i class="bi bi-quote" aria-hidden="true"></i></button>
                                <button type="button" class="md-toolbar-btn" data-md-fmt="link" title="Bağlantı" aria-label="Bağlantı"><i class="bi bi-link-45deg" aria-hidden="true"></i></button>
                            </div>
                            <div class="comment-mode-tabs" role="tablist" aria-label="Editör Modu">
                                <button type="button" class="comment-mode-tab active" role="tab" aria-selected="true" data-comment-tab="write">Yaz</button>
                                <button type="button" class="comment-mode-tab" role="tab" aria-selected="false" data-comment-tab="preview">Önizle</button>
                            </div>
                        </div>
                        <textarea id="comment-input" class="form-control comment-composer-textarea" rows="3" placeholder="Düşüncelerini paylaş... (u/kullanıcı veya n/topluluk etiketleyebilirsin)" maxlength="5000"></textarea>
                        <div id="commentPreviewBox" class="comment-composer-preview d-none"></div>
                        <div id="commentMediaPreview" class="comment-media-preview d-none"></div>
                        <div class="comment-composer-footer">
                            <div class="d-flex align-items-center gap-2 flex-wrap">
                                <input type="file" id="commentMediaInput" class="d-none" accept="image/*">
                                <button type="button" id="commentMediaPickBtn" class="action-pill action-pill-sm">
                                    <i class="bi bi-image" aria-hidden="true"></i><span>Görsel Ekle</span>
                                </button>
                                <span class="comment-shortcut-hint d-none d-sm-inline">Ctrl + Enter ile gönder</span>
                            </div>
                            <button type="submit" id="topCommentSubmitBtn" class="btn btn-primary btn-sm rounded-pill px-4 fw-semibold">Yorum Gönder</button>
                        </div>
                        <div id="mentionAcMenu" class="mention-ac-menu d-none" role="listbox"></div>
                    </div>
                </form>` : ''}

                <button type="button" id="liveCommentsBanner" class="live-comments-banner d-none">
                    <i class="bi bi-arrow-clockwise" aria-hidden="true"></i>
                    <span id="liveCommentsText">Yeni yorum var — Göster</span>
                </button>

                <div id="commentSearchEmpty" class="text-center text-muted small py-3 d-none">Aramanızla eşleşen yorum bulunamadı.</div>
                <div id="comments-list">
                    ${renderCommentsSkeleton()}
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
        void loadRelatedPosts(post);
    } catch {
        container.innerHTML = '<div class="alert alert-danger rounded-4">Gönderi bulunamadı veya silinmiş.</div>';
    }
}

async function loadRelatedPosts(post) {
    const section = document.getElementById('relatedPostsSection');
    const list = document.getElementById('relatedPostsList');
    const heading = document.getElementById('relatedPostsHeading');
    const commLink = document.getElementById('relatedCommunityLink');
    if (!section || !list || !post?.id) return;

    try {
        const items = await apiFetch(`/posts/${post.id}/related?limit=4`);
        if (!Array.isArray(items) || !items.length) {
            section.classList.add('d-none');
            return;
        }

        const hasSameComm = Boolean(post.community_name && items.some((x) => x.same_community));
        if (heading) {
            heading.textContent = hasSameComm
                ? `Sıradaki Tartışmalar · n/${post.community_name}`
                : 'Sıradaki Tartışmalar';
        }
        if (commLink) {
            if (post.community_name) {
                commLink.href = communityUrl(post.community_name);
                commLink.textContent = `n/${post.community_name} topluluğuna git`;
                commLink.classList.remove('d-none');
            } else {
                commLink.classList.add('d-none');
            }
        }

        list.innerHTML = items.map((item) => {
            const thumb = safeUrl(item.thumbnail_url);
            const dotColor = /^#[0-9a-fA-F]{6}$/.test(item.community_banner_color || '') ? item.community_banner_color : '#4a76a8';
            const commLabel = item.community_name
                ? `<span class="related-post-comm"><span class="left-joined-dot" style="background:${escapeHtml(dotColor)};"></span><span>n/${escapeHtml(item.community_name)}</span></span>`
                : '<span class="related-post-comm">Genel</span>';
            const badges = [
                item.is_nsfw ? '<span class="badge rounded-pill badge-nsfw">NSFW</span>' : '',
                item.is_spoiler ? '<span class="badge rounded-pill badge-spoiler">Spoiler</span>' : '',
                item.flair ? `<span class="badge rounded-pill bg-soft text-muted border fw-medium">${escapeHtml(item.flair)}</span>` : ''
            ].filter(Boolean).join(' ');

            return `
            <a href="${postUrl(item)}" class="related-post-item text-decoration-none">
                <div class="d-flex gap-3 align-items-start min-w-0 flex-grow-1">
                    <div class="min-w-0 flex-grow-1">
                        <div class="related-post-meta mb-1">
                            ${commLabel}
                            <span class="text-muted">&middot; ${formatRelativeTime(item.created_at)}</span>
                        </div>
                        <div class="related-post-title mb-1">${escapeHtml(item.title || 'Başlıksız Gönderi')}</div>
                        ${badges ? `<div class="d-flex flex-wrap gap-1 mb-2">${badges}</div>` : ''}
                        <div class="related-post-stats">
                            <span><i class="bi bi-shift" aria-hidden="true"></i>${Number(item.score || 0)}</span>
                            <span><i class="bi bi-chat-left-text" aria-hidden="true"></i>${Number(item.comment_count || 0)}</span>
                        </div>
                    </div>
                    ${thumb ? `<img src="${escapeHtml(thumb)}" class="related-post-thumb flex-shrink-0" alt="" loading="lazy">` : ''}
                </div>
            </a>`;
        }).join('');

        section.classList.remove('d-none');
    } catch {
        section.classList.add('d-none');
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
    const mediaInputEl = document.getElementById('commentMediaInput');
    const mediaPickBtnEl = document.getElementById('commentMediaPickBtn');
    const mediaPreviewEl = document.getElementById('commentMediaPreview');
    const commentDraftKey = `needit_comment_draft_${postId}`;
    let commentDraftTimer = null;
    let topMediaObjectUrl = null;

    const clearTopCommentMedia = () => {
        if (topMediaObjectUrl) {
            URL.revokeObjectURL(topMediaObjectUrl);
            topMediaObjectUrl = null;
        }
        if (mediaInputEl) mediaInputEl.value = '';
        if (mediaPreviewEl) {
            mediaPreviewEl.innerHTML = '';
            mediaPreviewEl.classList.add('d-none');
        }
        if (mediaPickBtnEl) {
            mediaPickBtnEl.innerHTML = '<i class="bi bi-image" aria-hidden="true"></i><span>Görsel Ekle</span>';
        }
    };

    mediaPickBtnEl?.addEventListener('click', () => {
        if (!requireAuthOrRedirect()) return;
        mediaInputEl?.click();
    });

    mediaInputEl?.addEventListener('change', () => {
        const file = mediaInputEl.files?.[0];
        if (!file) {
            clearTopCommentMedia();
            return;
        }
        if (topMediaObjectUrl) URL.revokeObjectURL(topMediaObjectUrl);
        topMediaObjectUrl = URL.createObjectURL(file);
        if (mediaPreviewEl) {
            mediaPreviewEl.innerHTML = `
                <div class="comment-media-chip">
                    <img src="${escapeHtml(topMediaObjectUrl)}" alt="" class="comment-media-thumb">
                    <span class="comment-media-name">${escapeHtml(file.name)}</span>
                    <button type="button" id="clearCommentMediaBtn" class="comment-media-remove" aria-label="Görseli kaldır">
                        <i class="bi bi-x-lg" aria-hidden="true"></i>
                    </button>
                </div>`;
            mediaPreviewEl.classList.remove('d-none');
            mediaPreviewEl.querySelector('#clearCommentMediaBtn')?.addEventListener('click', clearTopCommentMedia);
        }
        if (mediaPickBtnEl) {
            mediaPickBtnEl.innerHTML = '<i class="bi bi-image" aria-hidden="true"></i><span>Görseli Değiştir</span>';
        }
    });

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

    topCommentForm?.addEventListener('mousedown', (e) => {
        if (e.target.closest('[data-md-fmt]')) {
            e.preventDefault();
        }
    });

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
                const active = b === tabBtn;
                b.classList.toggle('active', active);
                b.setAttribute('aria-selected', active ? 'true' : 'false');
            });
            commentInputEl.classList.toggle('d-none', isPreview);
            commentPreviewEl.classList.toggle('d-none', !isPreview);
            if (isPreview) {
                const raw = commentInputEl.value.trim();
                commentPreviewEl.innerHTML = raw
                    ? renderCommentMarkdown(raw)
                    : '<span class="text-muted small">Önizlenecek metin yok.</span>';
                mentionAcEl?.classList.add('d-none');
            } else {
                commentInputEl.focus();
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
        const submitBtn = document.getElementById('topCommentSubmitBtn');
        if (submitBtn?.disabled) return;
        const input = document.getElementById('comment-input');
        const fileInput = document.getElementById('commentMediaInput');
        const content = input.value.trim();
        const file = fileInput?.files?.[0];

        if (!content && !file) {
            showToast('Yorum yazın veya bir görsel seçin.', 'warning');
            return;
        }

        const formData = new FormData();
        formData.append('content', content);
        if (file) formData.append('media', file);

        const prevLabel = submitBtn?.textContent || 'Yorum Gönder';
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = 'Gönderiliyor...';
        }

        try {
            const created = await apiFetch(`/comments/${postId}`, { method: 'POST', body: formData });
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
            clearTopCommentMedia();
            await loadComments({ highlightId: created?.id || null });
            showToast('Yorumunuz eklendi.', 'success');
        } catch (err) {
            showToast(err.message || 'Yorum gönderilemedi.', 'danger');
        } finally {
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.textContent = prevLabel;
            }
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
            return;
        }
        if (e.key === 'Escape') {
            const replyBox = e.target.closest('.reply-box');
            if (replyBox) {
                replyBox.classList.add('d-none');
                return;
            }
            if (e.target.closest('.edit-comment-form')) {
                loadComments();
            }
        }
    });

    const clearReplyMedia = (box) => {
        if (!box) return;
        const fileInput = box.querySelector('.reply-media-input');
        const previewEl = box.querySelector('.reply-media-preview');
        if (fileInput) fileInput.value = '';
        if (previewEl) {
            if (previewEl.dataset.objectUrl) {
                URL.revokeObjectURL(previewEl.dataset.objectUrl);
                delete previewEl.dataset.objectUrl;
            }
            previewEl.innerHTML = '';
            previewEl.classList.add('d-none');
        }
    };

    commentsList?.addEventListener('change', (e) => {
        const fileInput = e.target.closest('.reply-media-input');
        if (!fileInput) return;
        const box = fileInput.closest('.reply-box');
        const previewEl = box?.querySelector('.reply-media-preview');
        const form = box?.querySelector('.reply-form');
        const cid = Number(form?.dataset.parentId);
        const file = fileInput.files?.[0];
        if (!file) {
            clearReplyMedia(box);
            return;
        }
        if (previewEl) {
            if (previewEl.dataset.objectUrl) {
                URL.revokeObjectURL(previewEl.dataset.objectUrl);
            }
            const url = URL.createObjectURL(file);
            previewEl.dataset.objectUrl = url;
            previewEl.innerHTML = `
                <div class="comment-media-chip">
                    <img src="${escapeHtml(url)}" alt="" class="comment-media-thumb">
                    <span class="comment-media-name">${escapeHtml(file.name)}</span>
                    <button type="button" class="comment-media-remove" data-comment-action="clear-reply-media" data-comment-id="${cid}" aria-label="Görseli kaldır">
                        <i class="bi bi-x-lg" aria-hidden="true"></i>
                    </button>
                </div>`;
            previewEl.classList.remove('d-none');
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
            const branchId = Number(btn.dataset.branchId);
            const depth = Number(btn.dataset.branchDepth) || MAX_INITIAL_DEPTH;
            const node = latestCommentMap.get(branchId);
            if (!node) return;
            expandedBranchIds.add(branchId);
            const stubEl = btn.closest('.comment-thread-node');
            if (stubEl) {
                stubEl.outerHTML = renderCommentNode(node, depth);
            }
            return;
        }

        if (action === 'toggle-collapse') {
            const node = btn.closest('.comment-thread-node');
            if (!node) return;
            const collapsed = node.classList.toggle('is-collapsed');
            const railBtn = node.querySelector(':scope > .comment-thread-row > .comment-gutter > .comment-rail-btn');
            if (railBtn) railBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
            const toggleIcon = node.querySelector(':scope > .comment-thread-row > .comment-main > .comment-item > .comment-header .comment-meta-btn i');
            if (toggleIcon) toggleIcon.className = collapsed ? 'bi bi-plus-lg' : 'bi bi-dash-lg';
            return;
        }

        if (action === 'reply') {
            if (!requireAuthOrRedirect()) return;
            const box = document.getElementById(`reply-box-${cid}`);
            if (!box) return;
            const opening = box.classList.contains('d-none');
            box.classList.toggle('d-none', !opening);
            if (opening) {
                const textarea = box.querySelector('textarea');
                textarea?.focus();
                box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
            return;
        }

        if (action === 'cancel-reply') {
            const box = document.getElementById(`reply-box-${cid}`);
            if (!box) return;
            const textarea = box.querySelector('textarea');
            if (textarea) textarea.value = '';
            clearReplyMedia(box);
            box.classList.add('d-none');
            return;
        }

        if (action === 'pick-reply-media') {
            if (!requireAuthOrRedirect()) return;
            const box = document.getElementById(`reply-box-${cid}`);
            box?.querySelector('.reply-media-input')?.click();
            return;
        }

        if (action === 'clear-reply-media') {
            clearReplyMedia(document.getElementById(`reply-box-${cid}`));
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
                await loadComments();
                showToast('Yorum silindi.', 'success');
            } catch (err) {
                showToast(err.message || 'Yorum silinemedi.', 'danger');
            }
            return;
        }

        if (action === 'edit') {
            const node = btn.closest('.comment-item');
            const textEl = node?.querySelector('.comment-text');
            if (!textEl) return;
            const currentText = textEl.dataset.rawContent || textEl.textContent;
            textEl.innerHTML = `
                <form class="edit-comment-form" data-edit-id="${cid}">
                    <textarea class="form-control comment-edit-textarea mb-2" rows="3" maxlength="5000" required>${escapeHtml(currentText)}</textarea>
                    <div class="d-flex justify-content-end gap-2">
                        <button type="button" class="btn btn-sm btn-soft rounded-pill px-3" data-comment-action="cancel-edit">İptal</button>
                        <button type="submit" class="btn btn-sm btn-primary rounded-pill px-3 fw-semibold edit-submit-btn">Kaydet</button>
                    </div>
                </form>`;
            const textarea = textEl.querySelector('textarea');
            if (textarea) {
                textarea.focus();
                textarea.setSelectionRange(textarea.value.length, textarea.value.length);
            }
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
            const form = e.target;
            if (form.dataset.busy === '1') return;
            const parentId = Number(form.dataset.parentId);
            const textarea = form.querySelector('textarea');
            const fileInput = form.querySelector('.reply-media-input');
            const submitBtn = form.querySelector('.reply-submit-btn');
            const content = textarea ? textarea.value.trim() : '';
            const file = fileInput?.files?.[0];

            if (!content && !file) {
                showToast('Yanıt yazın veya bir görsel seçin.', 'warning');
                textarea?.focus();
                return;
            }

            form.dataset.busy = '1';
            const prevLabel = submitBtn?.textContent || 'Yanıtla';
            if (submitBtn) {
                submitBtn.disabled = true;
                submitBtn.textContent = 'Gönderiliyor...';
            }

            try {
                let body;
                if (file) {
                    const formData = new FormData();
                    formData.append('content', content);
                    formData.append('parentId', String(parentId));
                    formData.append('media', file);
                    body = formData;
                } else {
                    body = { content, parentId };
                }

                const created = await apiFetch(`/comments/${postId}`, { method: 'POST', body });
                clearReplyMedia(form.closest('.reply-box'));
                await loadComments({ highlightId: created?.id || null });
                showToast('Yanıtınız eklendi.', 'success');
            } catch (err) {
                showToast(err.message || 'Yanıt gönderilemedi.', 'danger');
            } finally {
                delete form.dataset.busy;
                if (submitBtn) {
                    submitBtn.disabled = false;
                    submitBtn.textContent = prevLabel;
                }
            }
            return;
        }

        if (e.target.classList.contains('edit-comment-form')) {
            e.preventDefault();
            const form = e.target;
            const cid = Number(form.dataset.editId);
            const textarea = form.querySelector('textarea');
            const submitBtn = form.querySelector('.edit-submit-btn');
            const content = textarea ? textarea.value.trim() : '';
            if (!content || form.dataset.busy === '1') return;

            form.dataset.busy = '1';
            if (submitBtn) submitBtn.disabled = true;
            try {
                await apiFetch(`/comments/${cid}`, {
                    method: 'PUT',
                    body: { content }
                });
                await loadComments({ highlightId: cid });
                showToast('Yorum güncellendi.', 'success');
            } catch (err) {
                showToast(err.message || 'Güncellenemedi.', 'danger');
            } finally {
                delete form.dataset.busy;
                if (submitBtn) submitBtn.disabled = false;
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
    renderNavbar();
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
