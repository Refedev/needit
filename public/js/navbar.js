import { apiFetch } from './api.js';
import { getCurrentUser, logout } from './state.js';
import { escapeHtml, safeUrl, formatRelativeTime } from './sanitize.js';
import { toggleTheme, syncThemeIcons } from './theme.js';
import { openDmModal, onNotificationEvent } from './dm.js';

let notificationsBound = false;

async function refreshNotificationsBadge() {
    const user = getCurrentUser();
    const badge = document.getElementById('notifBadge');
    if (!user || !badge) return;

    try {
        const data = await apiFetch('/notifications');
        if (data.unreadCount > 0) {
            badge.textContent = data.unreadCount > 99 ? '99+' : String(data.unreadCount);
            badge.classList.remove('d-none');
        } else {
            badge.classList.add('d-none');
        }
        renderNotificationsList(data.notifications || []);
    } catch {
        // silent fail on navbar badge
    }
}

function renderNotificationsList(items) {
    const list = document.getElementById('notifDropdownList');
    if (!list) return;

    if (!items.length) {
        list.innerHTML = '<div class="text-muted small text-center py-3 px-2">Henüz bildirim yok.</div>';
        return;
    }

    list.innerHTML = items.map((n) => `
        <a href="${n.post_id ? `post.html?id=${n.post_id}` : '#'}" class="dropdown-item py-2 px-3 border-bottom text-wrap ${n.is_read ? 'opacity-75' : 'fw-semibold bg-soft'}" data-notif-id="${n.id}">
            <div class="small">${escapeHtml(n.message)}</div>
            <div class="text-muted" style="font-size: 0.72rem;">${formatRelativeTime(n.created_at)}</div>
        </a>
    `).join('');
}

export function renderNavbar() {
    const host = document.getElementById('appNavbar');
    if (!host) return;

    const user = getCurrentUser();
    const params = new URLSearchParams(window.location.search);
    const currentQ = params.get('q') || '';
    const avatar = user ? safeUrl(user.avatar_url) : '';

    host.innerHTML = `
    <nav class="navbar navbar-expand-lg needit-navbar sticky-top">
        <div class="container gap-2 py-1">
            <a class="navbar-brand brand-logo fs-4 me-2" href="index.html">Needit<span class="brand-dot">.</span></a>

            <form id="navSearchForm" class="flex-grow-1 mx-lg-3" style="max-width: 440px;">
                <div class="input-group input-group-sm nav-search-group">
                    <span class="input-group-text ps-3"><i class="bi bi-search text-muted"></i></span>
                    <input type="search" id="navSearchInput" class="form-control py-2" placeholder="Gönderi veya topluluk ara..." value="${escapeHtml(currentQ)}">
                </div>
            </form>

            <div class="d-flex align-items-center gap-2 ms-auto">
                <button type="button" id="themeToggleBtn" class="nav-icon-btn" title="Tema Değiştir" aria-label="Tema Değiştir">
                    <i data-theme-icon class="bi bi-moon-stars-fill"></i>
                </button>

                ${user ? `
                    <a href="create.html" class="btn btn-primary btn-sm rounded-pill px-3 d-none d-sm-inline-flex align-items-center gap-1 fw-semibold">
                        <i class="bi bi-plus-lg"></i> <span>Paylaş</span>
                    </a>
                    <button type="button" id="navDmBtn" class="btn btn-sm btn-soft rounded-pill px-2 px-md-3" title="Mesajlar" aria-label="Mesajlar">
                        <i class="bi bi-chat-dots"></i><span class="d-none d-lg-inline">Mesajlar</span>
                    </button>

                    <div class="dropdown">
                        <button type="button" id="notifBellBtn" class="nav-icon-btn position-relative" data-bs-toggle="dropdown" aria-expanded="false" title="Bildirimler" aria-label="Bildirimler">
                            <i class="bi bi-bell"></i>
                            <span id="notifBadge" class="position-absolute top-0 start-100 translate-middle badge rounded-pill bg-danger d-none" style="font-size: 0.65rem;">0</span>
                        </button>
                        <div class="dropdown-menu dropdown-menu-end shadow rounded-4 p-0 overflow-hidden" style="width: 320px; max-height: 380px;">
                            <div class="d-flex justify-content-between align-items-center px-3 py-2 border-bottom">
                                <span class="fw-bold small">Bildirimler</span>
                                <button type="button" id="markAllNotifBtn" class="btn btn-link btn-sm p-0 text-decoration-none small">Tümünü okundu say</button>
                            </div>
                            <div id="notifDropdownList" class="overflow-auto" style="max-height: 320px;">
                                <div class="text-muted small text-center py-3">Yükleniyor...</div>
                            </div>
                        </div>
                    </div>

                    <a href="profile.html?user=${encodeURIComponent(user.username)}" class="nav-profile-pill ms-1">
                        ${avatar
                            ? `<img src="${escapeHtml(avatar)}" class="rounded-circle object-fit-cover" style="width:28px;height:28px;" alt="${escapeHtml(user.username)}">`
                            : `<div class="post-avatar mb-0" style="width:28px;height:28px;font-size:0.75rem;">${escapeHtml(user.username.charAt(0).toUpperCase())}</div>`
                        }
                        <span class="fw-semibold small d-none d-md-inline">${escapeHtml(user.username)}</span>
                        <span class="karma-pill d-none d-md-inline-flex">
                            <i class="bi bi-star-fill"></i> <span id="karmaScore">${user.karma}</span>
                        </span>
                    </a>
                    <button type="button" id="logoutBtn" class="nav-icon-btn text-danger" title="Çıkış Yap" aria-label="Çıkış Yap">
                        <i class="bi bi-box-arrow-right"></i>
                    </button>
                ` : `
                    <a href="login.html" class="btn btn-soft btn-sm rounded-pill px-3">Giriş Yap</a>
                    <a href="login.html?tab=register" class="btn btn-primary btn-sm rounded-pill px-3 d-none d-sm-inline-block fw-semibold">Kayıt Ol</a>
                `}
            </div>
        </div>
    </nav>`;

    syncThemeIcons();

    document.getElementById('themeToggleBtn')?.addEventListener('click', toggleTheme);
    document.getElementById('navSearchForm')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const q = document.getElementById('navSearchInput').value.trim();
        window.location.href = q ? `index.html?q=${encodeURIComponent(q)}` : 'index.html';
    });

    if (user) {
        document.getElementById('logoutBtn')?.addEventListener('click', logout);
        document.getElementById('navDmBtn')?.addEventListener('click', () => openDmModal());
        document.getElementById('markAllNotifBtn')?.addEventListener('click', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            await apiFetch('/notifications/read', { method: 'PUT', body: {} });
            refreshNotificationsBadge();
        });
        document.getElementById('notifDropdownList')?.addEventListener('click', async (e) => {
            const item = e.target.closest('[data-notif-id]');
            if (!item) return;
            apiFetch('/notifications/read', { method: 'PUT', body: { id: Number(item.dataset.notifId) } }).catch(() => {});
        });

        refreshNotificationsBadge();
        if (!notificationsBound) {
            notificationsBound = true;
            onNotificationEvent(() => refreshNotificationsBadge());
        }
    }
}
