import { apiFetch, getToken } from './api.js';
import { escapeHtml, safeUrl } from './sanitize.js';
import { getCurrentUser } from './state.js';
import { showToast } from './toast.js';

let socket = null;
let currentChatUserId = null;
let modalBound = false;
let dmUsersCache = [];
const notificationListeners = new Set();

export function onNotificationEvent(fn) {
    notificationListeners.add(fn);
    return () => notificationListeners.delete(fn);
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
          <div class="modal-body pt-0">
            <div class="row g-3" style="min-height: 420px;">
                <div class="col-12 col-md-4 border-end-md">
                    <input type="search" id="dmUserSearch" class="form-control form-control-sm rounded-pill mb-2 bg-soft" placeholder="Kullanıcı ara...">
                    <div id="dmUsersList" class="list-group list-group-flush overflow-auto" style="max-height: 360px;">
                        <div class="text-center text-muted small mt-3">Kullanıcılar yükleniyor...</div>
                    </div>
                </div>
                <div class="col-12 col-md-8 d-flex flex-column">
                    <div id="chatHeader" class="fw-bold mb-2 pb-2 border-bottom text-primary d-none"></div>
                    <div id="chatMessages" class="flex-grow-1 overflow-auto mb-3 dm-messages-area p-3 d-flex flex-column" style="height: 330px;">
                        <div class="text-muted small text-center my-auto">Sohbet başlatmak için soldan bir kullanıcı seçin.</div>
                    </div>
                    <form id="dmForm" class="d-none mt-auto d-flex gap-2">
                        <input type="text" id="dmInput" class="form-control rounded-pill bg-soft" placeholder="Mesaj yaz..." autocomplete="off" maxlength="2000">
                        <button type="submit" class="btn btn-primary rounded-circle px-3" aria-label="Gönder"><i class="bi bi-send-fill"></i></button>
                    </form>
                </div>
            </div>
          </div>
        </div>
      </div>
    </div>`;

    document.body.insertAdjacentHTML('beforeend', modalHtml);
}

function appendMessage(content, type) {
    const div = document.getElementById('chatMessages');
    if (!div) return;
    const wrapper = document.createElement('div');
    wrapper.className = `d-flex flex-column ${type === 'sent' ? 'align-items-end' : 'align-items-start'}`;

    const msgDiv = document.createElement('div');
    msgDiv.className = `message-bubble ${type}`;
    msgDiv.textContent = content;

    wrapper.appendChild(msgDiv);
    div.appendChild(wrapper);
    div.scrollTop = div.scrollHeight;
}

function renderUsersList(users) {
    const list = document.getElementById('dmUsersList');
    if (!list) return;

    if (!users.length) {
        list.innerHTML = '<div class="text-muted small text-center mt-3">Kullanıcı bulunamadı.</div>';
        return;
    }

    list.innerHTML = users.map((u) => {
        const avatar = safeUrl(u.avatar_url);
        const active = Number(currentChatUserId) === Number(u.id) ? 'active' : '';
        return `
            <button type="button" class="list-group-item list-group-item-action dm-user-item border-0 ${active}" data-dm-user-id="${u.id}" data-dm-username="${escapeHtml(u.username)}">
                <div class="d-flex align-items-center gap-2">
                    ${avatar
                        ? `<img src="${escapeHtml(avatar)}" class="rounded-circle object-fit-cover" style="width:32px;height:32px;" alt="">`
                        : `<div class="post-avatar mb-0 flex-shrink-0" style="width:32px;height:32px;font-size:0.8rem;">${escapeHtml(u.username.charAt(0).toUpperCase())}</div>`
                    }
                    <div class="text-truncate flex-grow-1 text-start">
                        <div class="fw-semibold small text-truncate">${escapeHtml(u.username)}</div>
                        ${u.last_message ? `<div class="text-muted text-truncate" style="font-size:0.75rem;">${escapeHtml(u.last_message)}</div>` : ''}
                    </div>
                </div>
            </button>
        `;
    }).join('');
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
    currentChatUserId = Number(userId);
    renderUsersList(dmUsersCache);

    const header = document.getElementById('chatHeader');
    const messagesDiv = document.getElementById('chatMessages');
    const form = document.getElementById('dmForm');

    header.textContent = `@${username}`;
    header.classList.remove('d-none');
    form.classList.remove('d-none');
    messagesDiv.innerHTML = '<div class="text-center small text-muted my-auto">Yükleniyor...</div>';

    try {
        const messages = await apiFetch(`/dm/history/${userId}`);
        const me = getCurrentUser();
        messagesDiv.innerHTML = '';
        if (!messages.length) {
            messagesDiv.innerHTML = '<div class="text-muted small text-center my-auto">Henüz mesaj yok. Merhaba de!</div>';
        } else {
            messages.forEach((m) => {
                const type = me && m.sender_id === me.id ? 'sent' : 'received';
                appendMessage(m.content, type);
            });
        }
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
        loadDmUsers(searchInput.value.trim());
    });

    let searchTimer = null;
    searchInput.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => loadDmUsers(searchInput.value.trim()), 250);
    });

    usersList.addEventListener('click', (e) => {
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
        try {
            await apiFetch('/dm/send', {
                method: 'POST',
                body: { receiverId: currentChatUserId, content }
            });
            const messagesDiv = document.getElementById('chatMessages');
            const emptyPlaceholder = messagesDiv.querySelector('.text-muted.text-center');
            if (emptyPlaceholder) emptyPlaceholder.remove();
            appendMessage(content, 'sent');
            input.value = '';
        } catch (err) {
            showToast(err.message || 'Mesaj gönderilemedi.', 'danger');
        } finally {
            input.disabled = false;
            input.focus();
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
    if (socket) return;

    socket = window.io({
        auth: { token }
    });

    socket.on('receive_message', (data) => {
        const modalEl = document.getElementById('dmModal');
        const isModalOpen = modalEl && modalEl.classList.contains('show');
        if (isModalOpen && Number(currentChatUserId) === Number(data.sender_id)) {
            appendMessage(data.content, 'received');
        } else {
            showToast(`${data.sender_username || 'Yeni mesaj'}: ${data.content}`, 'info');
        }
    });

    socket.on('notification', (notif) => {
        if (notif && notif.message) {
            showToast(notif.message, 'primary');
        }
        notificationListeners.forEach((fn) => fn(notif));
    });
}
