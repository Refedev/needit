import { apiFetch, getToken } from './api.js';
import { escapeHtml, safeUrl } from './sanitize.js';
import { getCurrentUser } from './state.js';
import { showToast } from './toast.js';
import { notifyDesktopIfFallback } from './push.js';

let socket = null;
let currentChatUserId = null;
let currentChatUsername = '';
let currentChatStatus = null;
let activeDmTab = 'chats';
let modalBound = false;
let dmUsersCache = [];
let dmUnreadCount = 0;
let lastRenderedDateKey = null;
let lastTypingSentAt = 0;
let typingStopTimer = null;
let remoteTypingHideTimer = null;
let hasSocketConnectedOnce = false;
let disconnectBannerTimer = null;
const notificationListeners = new Set();
const unreadListeners = new Set();
const customSocketListeners = new Map();

export function onNotificationEvent(fn) {
    notificationListeners.add(fn);
    return () => notificationListeners.delete(fn);
}

export function onDmUnreadChange(fn) {
    unreadListeners.add(fn);
    return () => unreadListeners.delete(fn);
}

export function onSocketEvent(event, fn) {
    if (!event || typeof fn !== 'function') return () => {};
    if (!customSocketListeners.has(event)) customSocketListeners.set(event, new Set());
    customSocketListeners.get(event).add(fn);
    if (socket) socket.on(event, fn);
    return () => {
        customSocketListeners.get(event)?.delete(fn);
        if (socket) socket.off(event, fn);
    };
}

export function emitSocketEvent(event, payload) {
    if (socket && event) {
        socket.emit(event, payload);
    }
}

export function getDmUnreadCount() {
    return dmUnreadCount;
}

function setDmUnreadCount(next) {
    dmUnreadCount = Math.max(0, Number(next) || 0);
    unreadListeners.forEach((fn) => fn(dmUnreadCount));
}

async function refreshDmUnreadCount() {
    if (!getCurrentUser()) return;
    try {
        const res = await apiFetch('/dm/unread-count');
        setDmUnreadCount(res.unreadCount || 0);
    } catch {
        // silent fail on badge refresh
    }
}

function formatDayLabel(date) {
    const now = new Date();
    const todayKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
    const yest = new Date(now);
    yest.setDate(now.getDate() - 1);
    const yestKey = `${yest.getFullYear()}-${yest.getMonth()}-${yest.getDate()}`;
    const key = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
    if (key === todayKey) return 'Bugün';
    if (key === yestKey) return 'Dün';
    return date.toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' });
}

function ensureDmModal() {
    if (document.getElementById('dmModal')) return;

    const modalHtml = `
    <div class="modal fade" id="dmModal" tabindex="-1" aria-labelledby="dmModalLabel" aria-hidden="true">
      <div class="modal-dialog modal-lg modal-dialog-centered">
        <div class="modal-content rounded-4 shadow">
          <div class="modal-header border-bottom-0 pb-2">
            <h5 class="modal-title fw-bold" id="dmModalLabel"><i class="bi bi-chat-dots text-primary me-2"></i>Mesajlar</h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Kapat"></button>
          </div>
          <div class="modal-body pt-0 dm-modal-body" id="dmModalBody">
            <div class="row g-3" style="min-height: 420px;">
                <div class="col-12 col-md-4 border-end-md dm-users-pane">
                    <input type="search" id="dmUserSearch" class="form-control form-control-sm rounded-pill mb-2 bg-soft" placeholder="Kullanıcı ara veya mesaj isteği gönder...">
                    <div id="dmInboxTabs" class="dm-inbox-tabs mb-2" role="tablist" aria-label="Mesaj kutusu">
                        <button type="button" class="dm-inbox-tab active" data-dm-tab="chats" role="tab" aria-selected="true">Sohbetler</button>
                        <button type="button" class="dm-inbox-tab" data-dm-tab="requests" role="tab" aria-selected="false">
                            <span>İstekler</span>
                            <span id="dmRequestsBadge" class="badge rounded-pill bg-danger ms-1 d-none">0</span>
                        </button>
                    </div>
                    <div id="dmUsersList" class="list-group list-group-flush overflow-auto" style="max-height: 326px;">
                        <div class="text-center text-muted small mt-3">Kullanıcılar yükleniyor...</div>
                    </div>
                </div>
                <div class="col-12 col-md-8 d-flex flex-column dm-chat-pane">
                    <div id="chatHeader" class="fw-bold mb-2 pb-2 border-bottom text-primary d-none d-flex align-items-center justify-content-between gap-2">
                        <div class="d-flex align-items-center gap-2 min-w-0">
                            <button type="button" id="dmBackBtn" class="btn btn-sm btn-soft rounded-circle d-md-none" style="width:30px;height:30px;padding:0;" aria-label="Listeye Dön">
                                <i class="bi bi-arrow-left" aria-hidden="true"></i>
                            </button>
                            <span id="dmChatTitle" class="text-truncate"></span>
                        </div>
                        <span id="dmTypingIndicator" class="dm-typing-indicator d-none">yazıyor...</span>
                    </div>
                    <div id="chatMessages" class="flex-grow-1 overflow-auto mb-2 dm-messages-area p-3 d-flex flex-column" style="height: 310px;">
                        <div class="text-muted small text-center my-auto">Sohbet başlatmak için soldan bir kullanıcı seçin.</div>
                    </div>
                    <div id="dmRequestBar" class="dm-request-bar d-none mb-2">
                        <div id="dmRequestPrompt" class="small fw-semibold mb-2"></div>
                        <div class="d-flex flex-wrap gap-2">
                            <button type="button" id="dmAcceptRequestBtn" class="btn btn-sm btn-primary rounded-pill px-3 fw-semibold">
                                <i class="bi bi-check-lg me-1" aria-hidden="true"></i>Evet, İsteği Kabul Et
                            </button>
                            <button type="button" id="dmRejectRequestBtn" class="btn btn-sm btn-outline-danger rounded-pill px-3 fw-semibold">
                                <i class="bi bi-x-lg me-1" aria-hidden="true"></i>Hayır, Kullanıcıyı Reddet
                            </button>
                        </div>
                    </div>
                    <div id="dmStatusNotice" class="dm-status-notice d-none small mb-2"></div>
                    <form id="dmForm" class="d-none mt-auto d-flex gap-2">
                        <input type="text" id="dmInput" class="form-control rounded-pill bg-soft" placeholder="Mesaj yaz..." autocomplete="off" maxlength="2000">
                        <button type="submit" id="dmSendBtn" class="btn btn-primary rounded-circle px-3" aria-label="Gönder"><i class="bi bi-send-fill"></i></button>
                    </form>
                </div>
            </div>
          </div>
        </div>
      </div>
    </div>`;

    document.body.insertAdjacentHTML('beforeend', modalHtml);
}

function appendMessage(content, type, createdAt = new Date().toISOString()) {
    const div = document.getElementById('chatMessages');
    if (!div) return;

    const dt = new Date(createdAt);
    if (!Number.isNaN(dt.getTime())) {
        const key = `${dt.getFullYear()}-${dt.getMonth()}-${dt.getDate()}`;
        if (key !== lastRenderedDateKey) {
            lastRenderedDateKey = key;
            const divider = document.createElement('div');
            divider.className = 'dm-day-divider';
            const span = document.createElement('span');
            span.textContent = formatDayLabel(dt);
            divider.appendChild(span);
            div.appendChild(divider);
        }
    }

    const wrapper = document.createElement('div');
    wrapper.className = `d-flex flex-column ${type === 'sent' ? 'align-items-end' : 'align-items-start'}`;

    const msgDiv = document.createElement('div');
    msgDiv.className = `message-bubble ${type}`;
    msgDiv.textContent = content;

    const timeEl = document.createElement('span');
    timeEl.className = 'dm-time';
    timeEl.textContent = Number.isNaN(dt.getTime())
        ? ''
        : dt.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });

    wrapper.appendChild(msgDiv);
    if (timeEl.textContent) wrapper.appendChild(timeEl);
    div.appendChild(wrapper);
    div.scrollTop = div.scrollHeight;
}

function renderStatusChip(u) {
    if (u.dm_status === 'connected') {
        return u.is_mutual_follow
            ? '<span class="badge rounded-pill bg-soft text-muted border dm-mini-badge">Ekli</span>'
            : '';
    }
    if (u.dm_status === 'outgoing_request') {
        return '<span class="badge rounded-pill bg-soft text-muted border dm-mini-badge">Onay bekliyor</span>';
    }
    if (u.dm_status === 'incoming_request') {
        return '<span class="badge rounded-pill badge-oc dm-mini-badge">İstek</span>';
    }
    if (u.dm_status === 'rejected' || u.dm_status === 'rejected_by_me') {
        return '<span class="badge rounded-pill badge-locked dm-mini-badge">Reddedildi</span>';
    }
    return '<span class="badge rounded-pill bg-soft text-muted border dm-mini-badge">1 mesaj hakkı</span>';
}

function renderUsersList(users) {
    const list = document.getElementById('dmUsersList');
    const reqBadge = document.getElementById('dmRequestsBadge');
    const searchVal = (document.getElementById('dmUserSearch')?.value || '').trim();
    if (!list) return;

    const incomingCount = users.filter((u) => u.dm_status === 'incoming_request').length;
    if (reqBadge) {
        reqBadge.textContent = String(incomingCount);
        reqBadge.classList.toggle('d-none', incomingCount === 0);
    }

    let visible = users;
    if (!searchVal) {
        if (activeDmTab === 'requests') {
            visible = users.filter((u) => u.dm_status === 'incoming_request');
        } else {
            visible = users.filter((u) => (
                u.dm_status !== 'incoming_request' &&
                u.dm_status !== 'rejected' &&
                u.dm_status !== 'rejected_by_me'
            ));
        }
    }

    if (!visible.length) {
        const msg = searchVal
            ? 'Kullanıcı bulunamadı.'
            : (activeDmTab === 'requests'
                ? 'Bekleyen mesaj isteği yok.'
                : 'Henüz sohbet yok. Karşılıklı takip ettiğin kişiler burada görünür veya yukarıdan kullanıcı arayıp mesaj isteği gönderebilirsin.');
        list.innerHTML = `<div class="text-muted small text-center mt-3 px-2">${msg}</div>`;
        return;
    }

    list.innerHTML = visible.map((u) => {
        const avatar = safeUrl(u.avatar_url);
        const active = Number(currentChatUserId) === Number(u.id) ? 'active' : '';
        const avatarEl = avatar
            ? `<img src="${escapeHtml(avatar)}" class="rounded-circle object-fit-cover flex-shrink-0" style="width:32px;height:32px;" alt="">`
            : `<div class="post-avatar mb-0 flex-shrink-0" style="width:32px;height:32px;font-size:0.8rem;">${escapeHtml(u.username.charAt(0).toUpperCase())}</div>`;

        if (!searchVal && activeDmTab === 'requests' && u.dm_status === 'incoming_request') {
            return `
            <div class="dm-req-inline-card ${active}" data-dm-req-card="${u.id}">
                <button type="button" class="btn btn-link text-start text-decoration-none p-0 w-100 d-flex align-items-center gap-2" data-dm-user-id="${u.id}" data-dm-username="${escapeHtml(u.username)}" style="color:var(--text-main);">
                    ${avatarEl}
                    <div class="min-w-0 flex-grow-1">
                        <div class="d-flex align-items-center justify-content-between gap-1">
                            <span class="fw-semibold small text-truncate">u/${escapeHtml(u.username)}</span>
                            ${Number(u.unread_count) > 0 ? `<span class="badge rounded-pill bg-danger">${u.unread_count}</span>` : ''}
                        </div>
                        ${u.last_message ? `<div class="text-muted text-truncate" style="font-size:0.75rem;">${escapeHtml(u.last_message)}</div>` : ''}
                    </div>
                </button>
                <div class="dm-req-inline-actions mt-2">
                    <button type="button" class="btn btn-sm btn-primary rounded-pill px-2 py-1 fw-semibold flex-grow-1" data-dm-req-action="accept" data-dm-target-id="${u.id}" data-dm-target-name="${escapeHtml(u.username)}">
                        Evet, Kabul Et
                    </button>
                    <button type="button" class="btn btn-sm btn-outline-danger rounded-pill px-2 py-1 fw-semibold flex-grow-1" data-dm-req-action="reject" data-dm-target-id="${u.id}" data-dm-target-name="${escapeHtml(u.username)}">
                        Hayır, Reddet
                    </button>
                </div>
            </div>`;
        }

        const chip = searchVal || u.dm_status !== 'connected' ? renderStatusChip(u) : '';
        return `
            <button type="button" class="list-group-item list-group-item-action dm-user-item border-0 ${active}" data-dm-user-id="${u.id}" data-dm-username="${escapeHtml(u.username)}">
                <div class="d-flex align-items-center gap-2">
                    ${avatarEl}
                    <div class="text-truncate flex-grow-1 text-start">
                        <div class="d-flex align-items-center justify-content-between gap-1">
                            <span class="fw-semibold small text-truncate d-inline-flex align-items-center gap-1">
                                ${u.is_online ? '<span class="online-dot" title="Çevrimiçi"></span>' : ''}
                                <span>${escapeHtml(u.username)}</span>
                                ${chip}
                            </span>
                            ${Number(u.unread_count) > 0 ? `<span class="badge rounded-pill bg-danger">${u.unread_count}</span>` : ''}
                        </div>
                        ${u.last_message ? `<div class="text-muted text-truncate" style="font-size:0.75rem;">${escapeHtml(u.last_message)}</div>` : ''}
                    </div>
                </div>
            </button>
        `;
    }).join('');
}

function applyChatStatusUi(status, username) {
    currentChatStatus = status;
    const reqBar = document.getElementById('dmRequestBar');
    const reqPrompt = document.getElementById('dmRequestPrompt');
    const notice = document.getElementById('dmStatusNotice');
    const form = document.getElementById('dmForm');
    const input = document.getElementById('dmInput');

    reqBar?.classList.add('d-none');
    notice?.classList.add('d-none');
    form?.classList.add('d-none');

    if (status === 'incoming_request') {
        if (reqPrompt) {
            reqPrompt.textContent = `u/${username} seninle ekli değil ve sana bir mesaj isteği gönderdi. Kabul edilsin mi?`;
        }
        reqBar?.classList.remove('d-none');
    } else if (status === 'outgoing_request') {
        if (notice) {
            notice.innerHTML = '<i class="bi bi-hourglass-split me-1" aria-hidden="true"></i>Mesaj isteğin gönderildi. Karşı taraf isteği kabul edene kadar yeni mesaj gönderemezsin.';
            notice.classList.remove('d-none');
        }
    } else if (status === 'rejected') {
        if (notice) {
            notice.innerHTML = '<i class="bi bi-slash-circle me-1" aria-hidden="true"></i>Bu kullanıcı mesaj isteğini reddetti.';
            notice.classList.remove('d-none');
        }
    } else if (status === 'blocked') {
        if (notice) {
            notice.innerHTML = '<i class="bi bi-shield-x me-1" aria-hidden="true"></i>Bu kullanıcıyla mesajlaşma engellenmiş.';
            notice.classList.remove('d-none');
        }
    } else if (status === 'none') {
        if (notice) {
            notice.innerHTML = '<i class="bi bi-envelope-paper me-1" aria-hidden="true"></i>Takip etmediğin bu kullanıcıya <strong>1 adet mesaj isteği</strong> gönderebilirsin. Kabul edildiğinde sohbete devam edebilirsin.';
            notice.classList.remove('d-none');
        }
        form?.classList.remove('d-none');
        if (input) input.placeholder = 'İlk mesaj isteğini yaz...';
    } else {
        form?.classList.remove('d-none');
        if (input) input.placeholder = 'Mesaj yaz...';
    }
}

async function handleDmRequestDecision(action, targetUserId, targetUsername) {
    const uid = Number(targetUserId);
    if (!uid) return;
    try {
        await apiFetch(`/dm/requests/${uid}/${action}`, { method: 'POST' });
        if (action === 'accept') {
            showToast(`u/${targetUsername || 'Kullanıcı'} mesaj isteği kabul edildi.`, 'success');
            activeDmTab = 'chats';
            document.querySelectorAll('#dmInboxTabs [data-dm-tab]').forEach((b) => {
                const isAct = b.dataset.dmTab === 'chats';
                b.classList.toggle('active', isAct);
                b.setAttribute('aria-selected', isAct ? 'true' : 'false');
            });
            await loadDmUsers(document.getElementById('dmUserSearch')?.value?.trim() || '');
            if (Number(currentChatUserId) === uid) {
                applyChatStatusUi('connected', targetUsername || currentChatUsername);
            }
        } else {
            showToast(`u/${targetUsername || 'Kullanıcı'} mesaj isteği reddedildi.`, 'info');
            if (Number(currentChatUserId) === uid) {
                currentChatUserId = null;
                currentChatUsername = '';
                document.getElementById('dmModalBody')?.classList.remove('dm-mobile-chat-open');
                document.getElementById('chatHeader')?.classList.add('d-none');
                document.getElementById('dmRequestBar')?.classList.add('d-none');
                document.getElementById('dmStatusNotice')?.classList.add('d-none');
                document.getElementById('dmForm')?.classList.add('d-none');
                const messagesDiv = document.getElementById('chatMessages');
                if (messagesDiv) {
                    messagesDiv.innerHTML = '<div class="text-muted small text-center my-auto">Sohbet başlatmak için soldan bir kullanıcı seçin.</div>';
                }
            }
            await Promise.all([
                loadDmUsers(document.getElementById('dmUserSearch')?.value?.trim() || ''),
                refreshDmUnreadCount()
            ]);
        }
    } catch (err) {
        showToast(err.message || 'İşlem başarısız.', 'danger');
    }
}

async function loadDmUsers(q = '') {
    const list = document.getElementById('dmUsersList');
    if (!list) return;
    try {
        const query = q ? `?q=${encodeURIComponent(q)}` : '';
        dmUsersCache = await apiFetch(`/dm/users${query}`);
        renderUsersList(dmUsersCache);
    } catch {
        list.innerHTML = '<div class="small text-danger p-2">Kullanıcılar yüklenemedi.</div>';
    }
}

async function openChat(userId, username) {
    if (currentChatUserId && socket) {
        socket.emit('dm_typing', { receiverId: currentChatUserId, isTyping: false });
    }
    currentChatUserId = Number(userId);
    currentChatUsername = username;
    lastRenderedDateKey = null;
    document.getElementById('dmModalBody')?.classList.add('dm-mobile-chat-open');
    document.getElementById('dmTypingIndicator')?.classList.add('d-none');

    const cachedUser = dmUsersCache.find((u) => Number(u.id) === currentChatUserId);
    if (cachedUser) cachedUser.unread_count = 0;
    renderUsersList(dmUsersCache);

    const header = document.getElementById('chatHeader');
    const titleEl = document.getElementById('dmChatTitle');
    const messagesDiv = document.getElementById('chatMessages');

    if (titleEl) titleEl.textContent = `@${username}`;
    header.classList.remove('d-none');
    document.getElementById('dmRequestBar')?.classList.add('d-none');
    document.getElementById('dmStatusNotice')?.classList.add('d-none');
    document.getElementById('dmForm')?.classList.add('d-none');
    messagesDiv.innerHTML = '<div class="text-center small text-muted my-auto">Yükleniyor...</div>';

    try {
        const [messages, statusInfo] = await Promise.all([
            apiFetch(`/dm/history/${userId}`),
            apiFetch(`/dm/status/${userId}`)
        ]);
        const me = getCurrentUser();
        messagesDiv.innerHTML = '';
        if (!messages.length) {
            messagesDiv.innerHTML = '<div class="text-muted small text-center my-auto">Henüz mesaj yok. Merhaba de!</div>';
        } else {
            messages.forEach((m) => {
                const type = me && m.sender_id === me.id ? 'sent' : 'received';
                appendMessage(m.content, type, m.created_at);
            });
        }
        applyChatStatusUi(statusInfo?.dm_status || 'connected', statusInfo?.username || username);
        refreshDmUnreadCount();
    } catch {
        messagesDiv.innerHTML = '<div class="text-danger small text-center my-auto">Mesaj geçmişi yüklenemedi.</div>';
    }
}

function bindDmModalEvents() {
    if (modalBound) return;
    modalBound = true;
    ensureDmModal();

    const modalEl = document.getElementById('dmModal');
    const usersList = document.getElementById('dmUsersList');
    const searchInput = document.getElementById('dmUserSearch');
    const dmForm = document.getElementById('dmForm');

    modalEl.addEventListener('show.bs.modal', () => {
        if (!currentChatUserId) {
            document.getElementById('dmModalBody')?.classList.remove('dm-mobile-chat-open');
        }
        loadDmUsers(searchInput.value.trim());
    });

    document.getElementById('dmBackBtn')?.addEventListener('click', () => {
        if (currentChatUserId && socket) {
            socket.emit('dm_typing', { receiverId: currentChatUserId, isTyping: false });
        }
        currentChatUserId = null;
        document.getElementById('dmModalBody')?.classList.remove('dm-mobile-chat-open');
        renderUsersList(dmUsersCache);
    });

    const dmInputEl = document.getElementById('dmInput');
    dmInputEl?.addEventListener('input', () => {
        if (!socket || !currentChatUserId) return;
        const now = Date.now();
        if (now - lastTypingSentAt > 1500) {
            lastTypingSentAt = now;
            socket.emit('dm_typing', { receiverId: currentChatUserId, isTyping: true });
        }
        clearTimeout(typingStopTimer);
        typingStopTimer = setTimeout(() => {
            if (socket && currentChatUserId) {
                socket.emit('dm_typing', { receiverId: currentChatUserId, isTyping: false });
            }
        }, 2500);
    });

    let searchTimer = null;
    searchInput.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => loadDmUsers(searchInput.value.trim()), 250);
    });

    document.getElementById('dmInboxTabs')?.addEventListener('click', (e) => {
        const tabBtn = e.target.closest('[data-dm-tab]');
        if (!tabBtn) return;
        activeDmTab = tabBtn.dataset.dmTab === 'requests' ? 'requests' : 'chats';
        document.querySelectorAll('#dmInboxTabs [data-dm-tab]').forEach((b) => {
            const isAct = b === tabBtn;
            b.classList.toggle('active', isAct);
            b.setAttribute('aria-selected', isAct ? 'true' : 'false');
        });
        renderUsersList(dmUsersCache);
    });

    document.getElementById('dmAcceptRequestBtn')?.addEventListener('click', () => {
        if (currentChatUserId) {
            void handleDmRequestDecision('accept', currentChatUserId, currentChatUsername);
        }
    });

    document.getElementById('dmRejectRequestBtn')?.addEventListener('click', () => {
        if (currentChatUserId) {
            void handleDmRequestDecision('reject', currentChatUserId, currentChatUsername);
        }
    });

    usersList.addEventListener('click', (e) => {
        const reqActionBtn = e.target.closest('[data-dm-req-action]');
        if (reqActionBtn) {
            e.stopPropagation();
            void handleDmRequestDecision(
                reqActionBtn.dataset.dmReqAction,
                reqActionBtn.dataset.dmTargetId,
                reqActionBtn.dataset.dmTargetName
            );
            return;
        }
        const btn = e.target.closest('[data-dm-user-id]');
        if (!btn) return;
        openChat(btn.dataset.dmUserId, btn.dataset.dmUsername);
    });

    dmForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const input = document.getElementById('dmInput');
        const content = input.value.trim();
        if (!content || !currentChatUserId) return;

        input.disabled = true;
        clearTimeout(typingStopTimer);
        if (socket && currentChatUserId) {
            socket.emit('dm_typing', { receiverId: currentChatUserId, isTyping: false });
        }
        try {
            const saved = await apiFetch('/dm/send', {
                method: 'POST',
                body: { receiverId: currentChatUserId, content }
            });
            const messagesDiv = document.getElementById('chatMessages');
            const emptyPlaceholder = messagesDiv.querySelector('.text-muted.text-center');
            if (emptyPlaceholder) emptyPlaceholder.remove();
            appendMessage(content, 'sent', saved.created_at);
            input.value = '';
            if (saved.dm_status === 'outgoing_request') {
                applyChatStatusUi('outgoing_request', currentChatUsername);
                showToast('Mesaj isteğin gönderildi. Onaylandığında sohbete devam edebilirsin.', 'success');
                void loadDmUsers(searchInput.value.trim());
            } else if (currentChatStatus === 'incoming_request' || currentChatStatus === 'rejected_by_me') {
                applyChatStatusUi('connected', currentChatUsername);
                void loadDmUsers(searchInput.value.trim());
            }
        } catch (err) {
            showToast(err.message || 'Mesaj gönderilemedi.', 'danger');
        } finally {
            input.disabled = false;
            if (!dmForm.classList.contains('d-none')) input.focus();
        }
    });
}

export function openDmModal(targetUserId = null, targetUsername = null) {
    if (!getCurrentUser()) {
        showToast('Mesaj göndermek için giriş yapmalısınız.', 'warning');
        return;
    }
    bindDmModalEvents();
    const modal = window.bootstrap.Modal.getOrCreateInstance(document.getElementById('dmModal'));
    modal.show();
    if (targetUserId && targetUsername) {
        openChat(targetUserId, targetUsername);
    }
}

export function initRealtime() {
    const user = getCurrentUser();
    const token = getToken();
    if (!user || !token || typeof window.io === 'undefined') return;

    bindDmModalEvents();
    refreshDmUnreadCount();

    // If opened via a DM push notification (?dm=<userId>&dmUser=<username>), open that chat immediately
    if (!window.__needitDmQueryHandled) {
        window.__needitDmQueryHandled = true;
        try {
            const params = new URLSearchParams(window.location.search);
            const dmUserId = Number(params.get('dm'));
            const dmUsername = params.get('dmUser') || '';
            if (Number.isInteger(dmUserId) && dmUserId > 0) {
                params.delete('dm');
                params.delete('dmUser');
                const nextSearch = params.toString();
                const cleanUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
                window.history.replaceState({}, '', cleanUrl);
                setTimeout(() => openDmModal(dmUserId, dmUsername || `Kullanıcı #${dmUserId}`), 150);
            }
        } catch {
            // ignore URL parsing errors
        }
    }

    if (socket) return;

    socket = window.io({
        auth: { token }
    });

    if (!window.__needitUnloadBound) {
        window.__needitUnloadBound = true;
        window.addEventListener('beforeunload', () => {
            window.__needitUnloading = true;
        });
    }

    socket.on('connect', () => {
        clearTimeout(disconnectBannerTimer);
        window.dispatchEvent(new CustomEvent('needit:connection', {
            detail: { status: 'online', recovered: hasSocketConnectedOnce }
        }));
        hasSocketConnectedOnce = true;
    });

    socket.on('disconnect', () => {
        if (window.__needitUnloading) return;
        clearTimeout(disconnectBannerTimer);
        disconnectBannerTimer = setTimeout(() => {
            if (socket && !socket.connected && !window.__needitUnloading) {
                window.dispatchEvent(new CustomEvent('needit:connection', {
                    detail: { status: 'reconnecting' }
                }));
            }
        }, 1800);
    });

    customSocketListeners.forEach((set, evt) => {
        set.forEach((fn) => socket.on(evt, fn));
    });

    socket.on('presence_update', (data) => {
        const cached = dmUsersCache.find((u) => Number(u.id) === Number(data?.user_id));
        if (cached) {
            cached.is_online = Boolean(data.online);
            renderUsersList(dmUsersCache);
        }
    });

    socket.on('receive_message', (data) => {
        const modalEl = document.getElementById('dmModal');
        const isModalOpen = modalEl && modalEl.classList.contains('show');
        const cached = dmUsersCache.find((u) => Number(u.id) === Number(data.sender_id));
        if (isModalOpen && Number(currentChatUserId) === Number(data.sender_id)) {
            appendMessage(data.content, 'received', data.created_at);
            document.getElementById('dmTypingIndicator')?.classList.add('d-none');
            apiFetch(`/dm/read/${data.sender_id}`, { method: 'PUT' }).catch(() => {});
            if (data.is_request) {
                applyChatStatusUi('incoming_request', data.sender_username || currentChatUsername);
                void loadDmUsers(document.getElementById('dmUserSearch')?.value?.trim() || '');
            }
        } else {
            setDmUnreadCount(dmUnreadCount + 1);
            if (cached && !data.is_request) {
                cached.unread_count = Number(cached.unread_count || 0) + 1;
                cached.last_message = data.content;
                renderUsersList(dmUsersCache);
            } else {
                void loadDmUsers(document.getElementById('dmUserSearch')?.value?.trim() || '');
            }
            const label = data.is_request
                ? `${data.sender_username || 'Yeni kullanıcı'} sana mesaj isteği gönderdi: ${data.content}`
                : `${data.sender_username || 'Yeni mesaj'}: ${data.content}`;
            showToast(label, 'info', {
                actionLabel: 'Aç',
                onAction: () => openDmModal(data.sender_id, data.sender_username)
            });
            void notifyDesktopIfFallback({
                title: data.is_request
                    ? `${data.sender_username || 'Yeni İstek'} — Mesaj İsteği`
                    : `${data.sender_username || 'Yeni Mesaj'} — Needit DM`,
                body: data.content,
                url: `/?dm=${data.sender_id}&dmUser=${encodeURIComponent(data.sender_username || '')}`,
                tag: `dm-${data.sender_id}`,
                type: 'dm',
                data: { senderId: data.sender_id, senderUsername: data.sender_username }
            });
        }
    });

    socket.on('dm_request_updated', async (data) => {
        if (!data) return;
        const otherId = Number(data.other_user_id);
        void loadDmUsers(document.getElementById('dmUserSearch')?.value?.trim() || '');
        if (Number(currentChatUserId) === otherId) {
            try {
                const statusInfo = await apiFetch(`/dm/status/${otherId}`);
                applyChatStatusUi(statusInfo?.dm_status || data.status, statusInfo?.username || currentChatUsername);
            } catch {
                // ignore
            }
        }
        if (data.status === 'accepted' && data.actor_username && data.actor_username !== getCurrentUser()?.username) {
            showToast(`u/${data.actor_username} mesaj isteğini kabul etti.`, 'success');
        }
    });

    socket.on('dm_typing', (data) => {
        const modalEl = document.getElementById('dmModal');
        const isModalOpen = modalEl && modalEl.classList.contains('show');
        const indicator = document.getElementById('dmTypingIndicator');
        if (!indicator || !isModalOpen || Number(currentChatUserId) !== Number(data?.sender_id)) {
            return;
        }
        clearTimeout(remoteTypingHideTimer);
        if (data.is_typing) {
            indicator.classList.remove('d-none');
            remoteTypingHideTimer = setTimeout(() => {
                indicator.classList.add('d-none');
            }, 4000);
        } else {
            indicator.classList.add('d-none');
        }
    });

    socket.on('notification', (notif) => {
        if (notif && notif.message) {
            showToast(notif.message, 'primary');
            const url = notif.post_id
                ? `/comments/${notif.post_id}${notif.comment_id ? `#comment-${notif.comment_id}` : ''}`
                : '/';
            void notifyDesktopIfFallback({
                title: 'Needit Bildirimi',
                body: notif.message,
                url,
                tag: `notif-${notif.id || notif.type || 'general'}`,
                type: notif.type || 'notification',
                data: { notificationId: notif.id, postId: notif.post_id || null, commentId: notif.comment_id || null }
            });
        }
        notificationListeners.forEach((fn) => fn(notif));
    });
}
