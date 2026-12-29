import { apiFetch } from './api.js';
import { getCurrentUser, logout } from './state.js';
import { escapeHtml, safeUrl, formatRelativeTime } from './sanitize.js';
import { toggleTheme, syncThemeIcons } from './theme.js';
import { openDmModal, onNotificationEvent, onDmUnreadChange, getDmUnreadCount } from './dm.js';
import { profileUrl, communityUrl } from './routes.js';
import { initHoverCards } from './hoverCard.js';
import { showToast } from './toast.js';
import { initCommandPalette, openCommandPalette } from './commandPalette.js';
import { syncPushSubscriptionIfGranted } from './push.js';

let notificationsBound = false;
let dmBadgeBound = false;
let connectionBannerBound = false;
let docClickBound = false;
let lastNavSignature = null;
const RECENT_SEARCH_KEY = 'needit_recent_searches';

function initConnectionBanner() {
    if (connectionBannerBound) return;
    connectionBannerBound = true;

    const showBanner = (text) => {
        let el = document.getElementById('connectionStatusBanner');
        if (!el) {
            document.body.insertAdjacentHTML('afterbegin', `
                <div id="connectionStatusBanner" class="connection-status-banner d-none" role="status" aria-live="polite">
                    <i class="bi bi-wifi-off me-2" aria-hidden="true"></i>
                    <span id="connectionStatusText">Bağlantı kesildi, yeniden bağlanılıyor...</span>
                </div>
            `);
            el = document.getElementById('connectionStatusBanner');
        }
        const textEl = document.getElementById('connectionStatusText');
        if (textEl && text) textEl.textContent = text;
        el?.classList.remove('d-none');
    };

    const hideBanner = () => {
        document.getElementById('connectionStatusBanner')?.classList.add('d-none');
    };

    window.addEventListener('offline', () => showBanner('İnternet bağlantısı kesildi.'));
    window.addEventListener('online', () => {
        hideBanner();
        showToast('Bağlantı yeniden kuruldu.', 'success');
    });
    window.addEventListener('needit:connection', (e) => {
        const status = e.detail?.status;
        if (status === 'reconnecting') {
            showBanner('Sunucu bağlantısı kesildi, yeniden bağlanılıyor...');
        } else if (status === 'online') {
            hideBanner();
            if (e.detail?.recovered) {
                showToast('Canlı bağlantı yeniden sağlandı.', 'success');
            }
        }
    });
}

function getRecentSearches() {
    try {
        const raw = localStorage.getItem(RECENT_SEARCH_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string' && x.trim()) : [];
    } catch {
        return [];
    }
}

function saveRecentSearch(q) {
    const clean = (q || '').trim().slice(0, 80);
    if (!clean) return;
    try {
        const next = [clean, ...getRecentSearches().filter((x) => x.toLowerCase() !== clean.toLowerCase())].slice(0, 5);
        localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(next));
    } catch {
        // ignore storage errors
    }
}

function removeRecentSearch(q) {
    try {
        const next = getRecentSearches().filter((x) => x !== q);
        localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(next));
    } catch {
        // ignore
    }
}

function updateDmBadges(count) {
    const num = Math.max(0, Number(count) || 0);
    const label = num > 99 ? '99+' : String(num);
    const navBadge = document.getElementById('dmUnreadBadge');
    if (navBadge) {
        navBadge.textContent = label;
        navBadge.classList.toggle('d-none', num === 0);
    }
    const mobileBadge = document.getElementById('mobileDmUnreadBadge');
    if (mobileBadge) {
        mobileBadge.textContent = label;
        mobileBadge.classList.toggle('d-none', num === 0);
    }
}

function ensureBackToTopButton() {
    let btn = document.getElementById('backToTopBtn');
    if (btn) return;
    document.body.insertAdjacentHTML('beforeend', `
        <button type="button" id="backToTopBtn" class="btn btn-sm btn-soft back-to-top-btn d-none" title="Yukarı Çık" aria-label="Yukarı Çık">
            <i class="bi bi-arrow-up" aria-hidden="true"></i>
            <span class="d-none d-sm-inline">Yukarı</span>
        </button>
    `);
    btn = document.getElementById('backToTopBtn');
    btn?.addEventListener('click', () => {
        window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    window.addEventListener('scroll', () => {
        btn?.classList.toggle('d-none', window.scrollY < 450);
    }, { passive: true });
}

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

function getNotifMeta(type) {
    switch (type) {
        case 'upvote':
            return { icon: 'bi-shift-fill', cls: 'notif-icon--upvote' };
        case 'comment':
        case 'reply':
            return { icon: 'bi-chat-dots-fill', cls: 'notif-icon--comment' };
        case 'award':
            return { icon: 'bi-trophy-fill', cls: 'notif-icon--award' };
        case 'follow':
            return { icon: 'bi-person-plus-fill', cls: 'notif-icon--follow' };
        case 'streak':
            return { icon: 'bi-fire', cls: 'notif-icon--award' };
        default:
            return { icon: 'bi-bell-fill', cls: 'notif-icon--default' };
    }
}

function renderNotificationsList(items) {
    const list = document.getElementById('notifDropdownList');
    if (!list) return;

    if (!items.length) {
        list.innerHTML = '<div class="text-muted small text-center py-3 px-2">Henüz bildirim yok.</div>';
        return;
    }

    list.innerHTML = items.map((n) => {
        const meta = getNotifMeta(n.type);
        const href = n.post_id
            ? `/comments/${n.post_id}${n.comment_id ? `#comment-${n.comment_id}` : ''}`
            : (n.type === 'streak' ? '/profile' : '#');
        return `
        <a href="${href}" class="dropdown-item py-2 px-3 border-bottom text-wrap ${n.is_read ? 'opacity-75' : 'fw-semibold bg-soft'}" data-notif-id="${n.id}">
            <div class="d-flex align-items-start gap-2">
                <span class="notif-icon ${meta.cls}"><i class="bi ${meta.icon}" aria-hidden="true"></i></span>
                <div class="min-w-0 flex-grow-1">
                    <div class="small">${escapeHtml(n.message)}</div>
                    <div class="text-muted" style="font-size: 0.72rem;">${formatRelativeTime(n.created_at)}</div>
                </div>
            </div>
        </a>`;
    }).join('');
}

function renderMobileBottomBar(user) {
    const existing = document.getElementById('mobileBottomNav');
    if (existing) existing.remove();
    const p = window.location.pathname;
    const isHome = p === '/' || p === '/index.html';
    const isSearch = p === '/search' || p === '/search.html';
    const isCreate = p === '/submit' || p === '/create.html';
    const isProfile = p.startsWith('/u/') || p === '/profile.html';

    const html = `
    <nav id="mobileBottomNav" class="mobile-bottom-nav d-md-none" aria-label="Alt Gezinme">
        <a href="/" class="mobile-bottom-item ${isHome ? 'active' : ''}">
            <span class="mobile-nav-icon-wrap"><i class="bi bi-house${isHome ? '-fill' : ''}" aria-hidden="true"></i></span>
            <span>Akış</span>
        </a>
        <a href="/search" class="mobile-bottom-item ${isSearch ? 'active' : ''}">
            <span class="mobile-nav-icon-wrap"><i class="bi bi-search" aria-hidden="true"></i></span>
            <span>Keşfet</span>
        </a>
        <a href="/submit" class="mobile-bottom-item mobile-bottom-create ${isCreate ? 'active' : ''}" aria-label="Yeni Gönderi Paylaş" title="Paylaş">
            <span class="mobile-create-fab"><i class="bi bi-plus-lg" aria-hidden="true"></i></span>
        </a>
        <button type="button" id="mobileBottomDmBtn" class="mobile-bottom-item border-0 bg-transparent">
            <span class="mobile-nav-icon-wrap">
                <i class="bi bi-chat-dots" aria-hidden="true"></i>
                <span id="mobileDmUnreadBadge" class="mobile-nav-badge badge rounded-pill bg-danger d-none">0</span>
            </span>
            <span>Mesaj</span>
        </button>
        <a href="${user ? profileUrl(user.username) : '/login'}" class="mobile-bottom-item ${isProfile ? 'active' : ''}">
            <span class="mobile-nav-icon-wrap"><i class="bi bi-person${isProfile ? '-fill' : ''}" aria-hidden="true"></i></span>
            <span>${user ? 'Profil' : 'Giriş'}</span>
        </a>
    </nav>`;

    document.body.insertAdjacentHTML('beforeend', html);
    document.getElementById('mobileBottomDmBtn')?.addEventListener('click', () => openDmModal());
}

export function renderNavbar() {
    const host = document.getElementById('appNavbar');
    if (!host) return;

    const user = getCurrentUser();
    const params = new URLSearchParams(window.location.search);
    const currentQ = params.get('q') || '';
    const avatar = user ? safeUrl(user.avatar_url) : '';
    const isCreatePage = window.location.pathname === '/submit' || window.location.pathname === '/create.html';

    const signature = `${user ? `${user.id}:${user.username}:${avatar}:${user.email_verified ? 1 : 0}` : 'guest'}|${currentQ}|${isCreatePage ? 1 : 0}`;
    if (lastNavSignature === signature && host.querySelector('.needit-navbar:not([data-ssr-shell])')) {
        if (user) {
            const karmaEl = document.getElementById('karmaScore');
            const coinEl = document.getElementById('coinScore');
            if (karmaEl) karmaEl.textContent = String(user.karma ?? 0);
            if (coinEl) coinEl.textContent = String(user.coins ?? 0);
        }
        return;
    }
    lastNavSignature = signature;

    const showVerifyBanner = Boolean(
        user &&
        user.email &&
        !user.email_verified &&
        !sessionStorage.getItem('needit_verify_banner_dismissed')
    );

    host.innerHTML = `
    <nav class="navbar navbar-expand-lg needit-navbar sticky-top">
        <div class="container needit-shell nav-bar-inner">
            <a class="navbar-brand brand-logo fs-4 me-1 me-lg-2" href="/">
                <span class="brand-mark"><i class="bi bi-chat-square-quote-fill" aria-hidden="true"></i></span>
                <span>Needit<span class="brand-dot">.</span></span>
            </a>

            <form id="navSearchForm" class="d-none d-md-block nav-search-slot position-relative">
                <div class="input-group input-group-sm nav-search-group align-items-center">
                    <span class="input-group-text ps-3"><i class="bi bi-search text-muted" aria-hidden="true"></i></span>
                    <input type="search" id="navSearchInput" class="form-control" autocomplete="off" placeholder="Gönderi, topluluk veya kullanıcı ara..." value="${escapeHtml(currentQ)}">
                    <button type="button" id="openCmdPaletteBtn" class="nav-kbd-trigger d-none d-md-inline-flex" title="Hızlı Komut Paleti (Ctrl+K)" aria-label="Hızlı Komut Paleti">
                        <span>Ctrl K</span>
                    </button>
                </div>
                <div id="searchTypeahead" class="search-typeahead d-none" role="listbox"></div>
            </form>

            <div class="nav-right-actions d-flex align-items-center gap-2 ms-auto">
                ${user ? `
                    <a href="/submit" class="btn btn-primary nav-create-btn fw-semibold d-none d-md-inline-flex ${isCreatePage ? 'is-current' : ''}">
                        <i class="bi bi-plus-lg" aria-hidden="true"></i>
                        <span>Paylaş</span>
                    </a>

                    <span class="nav-divider d-none d-md-inline-block" aria-hidden="true"></span>

                    <button type="button" id="navDmBtn" class="nav-icon-btn position-relative d-none d-md-inline-flex" title="Mesajlar" aria-label="Mesajlar">
                        <i class="bi bi-chat-dots" aria-hidden="true"></i>
                        <span id="dmUnreadBadge" class="nav-dot-badge badge rounded-pill bg-danger d-none">0</span>
                    </button>

                    <div class="dropdown">
                        <button type="button" id="notifBellBtn" class="nav-icon-btn position-relative" data-bs-toggle="dropdown" aria-expanded="false" title="Bildirimler" aria-label="Bildirimler">
                            <i class="bi bi-bell" aria-hidden="true"></i>
                            <span id="notifBadge" class="nav-dot-badge badge rounded-pill bg-danger d-none">0</span>
                        </button>
                        <div class="dropdown-menu dropdown-menu-end shadow rounded-4 p-0 overflow-hidden notif-dropdown-menu">
                            <div class="d-flex justify-content-between align-items-center px-3 py-2 border-bottom">
                                <span class="fw-bold small">Bildirimler</span>
                                <button type="button" id="markAllNotifBtn" class="btn btn-link btn-sm p-0 text-decoration-none small">Tümünü okundu say</button>
                            </div>
                            <div id="notifDropdownList" class="overflow-auto" style="max-height: 320px;">
                                <div class="text-muted small text-center py-3">Yükleniyor...</div>
                            </div>
                        </div>
                    </div>

                    <button type="button" id="themeToggleBtn" class="nav-icon-btn" title="Tema Değiştir" aria-label="Tema Değiştir">
                        <i data-theme-icon class="bi bi-moon-stars-fill" aria-hidden="true"></i>
                    </button>

                    <a href="/settings" class="nav-icon-btn d-md-none" title="Ayarlar &amp; Geri Bildirim" aria-label="Ayarlar">
                        <i class="bi bi-gear" aria-hidden="true"></i>
                    </a>

                    <div class="dropdown d-none d-md-inline-block">
                        <button type="button" id="navAccountBtn" class="nav-profile-trigger" data-bs-toggle="dropdown" aria-expanded="false" aria-label="Hesap menüsü">
                            ${avatar
                                ? `<img src="${escapeHtml(avatar)}" class="rounded-circle object-fit-cover" style="width:26px;height:26px;" alt="${escapeHtml(user.username)}">`
                                : `<div class="post-avatar mb-0" style="width:26px;height:26px;font-size:0.74rem;">${escapeHtml(user.username.charAt(0).toUpperCase())}</div>`
                            }
                            <span class="nav-profile-name">${escapeHtml(user.username)}</span>
                            <i class="bi bi-chevron-down nav-profile-chevron" aria-hidden="true"></i>
                        </button>
                        <ul class="dropdown-menu dropdown-menu-end shadow rounded-4 nav-account-menu">
                            <li>
                                <div class="nav-account-header">
                                    <div class="d-flex align-items-center gap-2 mb-2">
                                        ${avatar
                                            ? `<img src="${escapeHtml(avatar)}" class="rounded-circle object-fit-cover" style="width:32px;height:32px;" alt="${escapeHtml(user.username)}">`
                                            : `<div class="post-avatar mb-0" style="width:32px;height:32px;font-size:0.82rem;">${escapeHtml(user.username.charAt(0).toUpperCase())}</div>`
                                        }
                                        <div class="min-w-0">
                                            <div class="fw-bold small text-truncate">u/${escapeHtml(user.username)}</div>
                                            <div class="text-muted" style="font-size:0.72rem;">Needit Üyesi</div>
                                        </div>
                                    </div>
                                    <div class="d-flex flex-wrap gap-1">
                                        <span class="karma-pill" title="Karma">
                                            <i class="bi bi-star-fill" aria-hidden="true"></i> <span id="karmaScore">${user.karma}</span>
                                        </span>
                                        <span class="coin-pill" title="Coin Bakiyesi">
                                            <i class="bi bi-coin" aria-hidden="true"></i> <span id="coinScore">${user.coins ?? 0}</span>
                                        </span>
                                    </div>
                                </div>
                            </li>
                            <li>
                                <a class="dropdown-item rounded-3" href="${profileUrl(user.username)}">
                                    <i class="bi bi-person me-2 text-muted" aria-hidden="true"></i>Profilim
                                </a>
                            </li>
                            <li>
                                <a class="dropdown-item rounded-3" href="/settings">
                                    <i class="bi bi-gear me-2 text-muted" aria-hidden="true"></i>Ayarlar
                                </a>
                            </li>
                            <li>
                                <a class="dropdown-item rounded-3" href="/settings?tab=feedback">
                                    <i class="bi bi-megaphone me-2 text-muted" aria-hidden="true"></i>Geri Bildirim (Beta)
                                </a>
                            </li>
                            <li><hr class="dropdown-divider my-1"></li>
                            <li>
                                <button type="button" id="logoutBtn" class="dropdown-item rounded-3 nav-logout-item">
                                    <i class="bi bi-box-arrow-right me-2" aria-hidden="true"></i>Çıkış Yap
                                </button>
                            </li>
                        </ul>
                    </div>
                ` : `
                    <a href="/settings" class="nav-icon-btn" title="Ayarlar &amp; Geri Bildirim" aria-label="Ayarlar">
                        <i class="bi bi-gear" aria-hidden="true"></i>
                    </a>
                    <button type="button" id="themeToggleBtn" class="nav-icon-btn" title="Tema Değiştir" aria-label="Tema Değiştir">
                        <i data-theme-icon class="bi bi-moon-stars-fill" aria-hidden="true"></i>
                    </button>
                    <span class="nav-divider d-none d-sm-inline-block" aria-hidden="true"></span>
                    <a href="/login" class="btn btn-soft nav-action-pill">Giriş Yap</a>
                    <a href="/login?tab=register" class="btn btn-primary nav-action-pill fw-semibold d-none d-sm-inline-flex">Kayıt Ol</a>
                `}
            </div>
        </div>
    </nav>
    ${showVerifyBanner ? `
        <div id="verifyEmailBanner" class="verify-email-banner">
            <div class="container needit-shell d-flex align-items-center justify-content-between flex-wrap gap-2 py-2">
                <div class="d-flex align-items-center gap-2 small fw-medium">
                    <i class="bi bi-envelope-exclamation-fill" aria-hidden="true"></i>
                    <span>E-posta adresiniz (<strong>${escapeHtml(user.email)}</strong>) henüz doğrulanmadı.</span>
                </div>
                <div class="d-flex align-items-center gap-2">
                    <button type="button" id="resendVerifyBannerBtn" class="btn btn-sm btn-soft rounded-pill px-3 py-0 fw-semibold">Tekrar Gönder</button>
                    <button type="button" id="dismissVerifyBannerBtn" class="btn btn-sm btn-link text-reset p-0 px-1" aria-label="Bildirimi kapat"><i class="bi bi-x-lg" aria-hidden="true"></i></button>
                </div>
            </div>
        </div>
    ` : ''}`;

    syncThemeIcons();
    renderMobileBottomBar(user);
    ensureBackToTopButton();
    initHoverCards();
    initCommandPalette();
    initConnectionBanner();
    document.getElementById('openCmdPaletteBtn')?.addEventListener('click', () => openCommandPalette());
    if ('serviceWorker' in navigator && !window.__needitSwRegistered) {
        window.__needitSwRegistered = true;
        navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
            .then((reg) => reg.update().catch(() => {}))
            .catch(() => {});
        navigator.serviceWorker.addEventListener('message', (event) => {
            if (event.data?.type === 'needit:open-dm') {
                openDmModal(event.data.senderId || null, event.data.senderUsername || null);
            }
        });
    }

    document.getElementById('themeToggleBtn')?.addEventListener('click', toggleTheme);
    if (!window.__needitSearchKbdBound) {
        window.__needitSearchKbdBound = true;
        document.addEventListener('keydown', (e) => {
            if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
            const tag = e.target?.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return;
            const searchInput = document.getElementById('navSearchInput');
            if (searchInput) {
                e.preventDefault();
                searchInput.focus();
                searchInput.select();
            }
        });
    }

    const searchForm = document.getElementById('navSearchForm');
    const searchInput = document.getElementById('navSearchInput');
    const typeahead = document.getElementById('searchTypeahead');
    let typeaheadTimer = null;
    let taSeq = 0;

    const closeTypeahead = () => {
        if (!typeahead) return;
        typeahead.classList.add('d-none');
        typeahead.innerHTML = '';
    };

    const renderRecentDropdown = () => {
        if (!typeahead) return;
        const recent = getRecentSearches();
        if (!recent.length) {
            closeTypeahead();
            return;
        }
        typeahead.innerHTML = `
            <div class="typeahead-section-title">Son Aramalar</div>
            ${recent.map((q) => `
                <div class="typeahead-item" data-ta-href="/search?q=${encodeURIComponent(q)}">
                    <a href="/search?q=${encodeURIComponent(q)}" class="text-decoration-none flex-grow-1 text-truncate" style="color:var(--text-main);">
                        <i class="bi bi-clock-history text-muted me-2"></i>${escapeHtml(q)}
                    </a>
                    <button type="button" class="btn btn-sm btn-link text-muted p-0 px-1" data-ta-remove="${escapeHtml(q)}" aria-label="Aramayı sil">
                        <i class="bi bi-x"></i>
                    </button>
                </div>
            `).join('')}
        `;
        typeahead.classList.remove('d-none');
    };

    const fetchAndRenderSuggestions = async (q) => {
        if (!typeahead) return;
        const seq = ++taSeq;
        try {
            const [comms, users] = await Promise.all([
                apiFetch(`/communities?q=${encodeURIComponent(q)}&limit=4`),
                apiFetch(`/users/search?q=${encodeURIComponent(q)}&limit=4`)
            ]);
            if (seq !== taSeq) return;
            let html = '';
            if (Array.isArray(comms) && comms.length) {
                html += `<div class="typeahead-section-title">Topluluklar</div>`;
                html += comms.map((c) => `
                    <a href="${communityUrl(c.name)}" class="typeahead-item" data-no-hover="true">
                        <span class="d-flex align-items-center gap-2 text-truncate">
                            <span class="rounded-circle d-inline-block flex-shrink-0" style="width:10px;height:10px;background:${escapeHtml(c.banner_color || '#4a76a8')};"></span>
                            <span class="fw-semibold">n/${escapeHtml(c.name)}</span>
                        </span>
                        <span class="small text-muted">${c.member_count ?? 0} üye</span>
                    </a>
                `).join('');
            }
            if (Array.isArray(users) && users.length) {
                html += `<div class="typeahead-section-title">Kullanıcılar</div>`;
                html += users.map((u) => `
                    <a href="${profileUrl(u.username)}" class="typeahead-item" data-no-hover="true">
                        <span class="d-flex align-items-center gap-2 text-truncate">
                            <i class="bi bi-person-circle text-muted"></i>
                            <span class="fw-semibold">u/${escapeHtml(u.username)}</span>
                        </span>
                        <span class="small text-muted">${u.karma ?? 0} Karma</span>
                    </a>
                `).join('');
            }
            html += `
                <a href="/search?q=${encodeURIComponent(q)}" class="typeahead-item fw-semibold text-primary border-top mt-1 pt-2">
                    <span><i class="bi bi-search me-2"></i>"${escapeHtml(q)}" için tüm sonuçları ara</span>
                    <i class="bi bi-arrow-right"></i>
                </a>
            `;
            typeahead.innerHTML = html;
            typeahead.classList.remove('d-none');
        } catch {
            // keep silent on typeahead network failure
        }
    };

    searchInput?.addEventListener('focus', () => {
        const q = searchInput.value.trim();
        if (!q) renderRecentDropdown();
    });

    searchInput?.addEventListener('input', () => {
        const q = searchInput.value.trim();
        clearTimeout(typeaheadTimer);
        if (!q) {
            renderRecentDropdown();
            return;
        }
        if (q.length < 2) {
            closeTypeahead();
            return;
        }
        typeaheadTimer = setTimeout(() => fetchAndRenderSuggestions(q), 220);
    });

    searchInput?.addEventListener('keydown', (e) => {
        if (!typeahead || typeahead.classList.contains('d-none')) return;
        const items = Array.from(typeahead.querySelectorAll('.typeahead-item'));
        if (!items.length) return;
        const currIdx = items.findIndex((el) => el.classList.contains('active'));

        if (e.key === 'ArrowDown') {
            e.preventDefault();
            items.forEach((el) => el.classList.remove('active'));
            const next = items[(currIdx + 1) % items.length];
            next.classList.add('active');
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            items.forEach((el) => el.classList.remove('active'));
            const prev = items[(currIdx - 1 + items.length) % items.length];
            prev.classList.add('active');
        } else if (e.key === 'Enter' && currIdx >= 0) {
            e.preventDefault();
            const target = items[currIdx];
            const href = target.getAttribute('href') || target.dataset.taHref;
            if (href) window.location.href = href;
        } else if (e.key === 'Escape') {
            closeTypeahead();
            searchInput.blur();
        }
    });

    typeahead?.addEventListener('click', (e) => {
        const remBtn = e.target.closest('[data-ta-remove]');
        if (remBtn) {
            e.preventDefault();
            e.stopPropagation();
            removeRecentSearch(remBtn.dataset.taRemove);
            renderRecentDropdown();
        }
    });

    if (!docClickBound) {
        docClickBound = true;
        document.addEventListener('click', (e) => {
            const activeForm = document.getElementById('navSearchForm');
            const activeTa = document.getElementById('searchTypeahead');
            if (activeForm && activeTa && !activeForm.contains(e.target)) {
                activeTa.classList.add('d-none');
                activeTa.innerHTML = '';
            }
        });
    }

    searchForm?.addEventListener('submit', (e) => {
        e.preventDefault();
        const q = searchInput.value.trim();
        if (q) saveRecentSearch(q);
        window.location.href = q ? `/search?q=${encodeURIComponent(q)}` : '/search';
    });

    if (user) {
        const resendBtn = document.getElementById('resendVerifyBannerBtn');
        resendBtn?.addEventListener('click', async () => {
            resendBtn.disabled = true;
            try {
                const res = await apiFetch('/auth/resend-verification', { method: 'POST' });
                showToast(res.message || 'Doğrulama bağlantısı gönderildi.', 'success');
            } catch (err) {
                showToast(err.message || 'Doğrulama e-postası gönderilemedi.', 'danger');
            } finally {
                setTimeout(() => {
                    if (resendBtn.isConnected) resendBtn.disabled = false;
                }, 4000);
            }
        });

        document.getElementById('dismissVerifyBannerBtn')?.addEventListener('click', () => {
            sessionStorage.setItem('needit_verify_banner_dismissed', '1');
            document.getElementById('verifyEmailBanner')?.remove();
        });

        updateDmBadges(getDmUnreadCount());
        if (!dmBadgeBound) {
            dmBadgeBound = true;
            onDmUnreadChange((cnt) => updateDmBadges(cnt));
        }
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
        syncPushSubscriptionIfGranted().catch(() => {});
        if (!notificationsBound) {
            notificationsBound = true;
            onNotificationEvent(() => refreshNotificationsBadge());
        }
    }
}
