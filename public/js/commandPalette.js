import { apiFetch } from './api.js';
import { getCurrentUser } from './state.js';
import { escapeHtml } from './sanitize.js';
import { toggleTheme } from './theme.js';
import { communityUrl, profileUrl } from './routes.js';
import { openDmModal } from './dm.js';
import { openCreateCommunityModal } from './createCommunityModal.js';

let initialized = false;
let currentItems = [];
let activeIdx = 0;
let searchSeq = 0;
let searchTimer = null;

function buildStaticCommands() {
    const user = getCurrentUser();
    const list = [
        { id: 'home', label: 'Ana Akış', sub: 'Tüm gönderiler', icon: 'bi-house-door-fill', action: () => { window.location.href = '/'; } },
        { id: 'submit', label: 'Yeni Gönderi Paylaş', sub: '/submit', icon: 'bi-plus-square-fill', action: () => { window.location.href = '/submit'; } },
        { id: 'create-comm', label: 'Yeni Topluluk Oluştur', sub: 'n/... topluluğu kur', icon: 'bi-people-fill', action: () => openCreateCommunityModal() },
        { id: 'search', label: 'Gelişmiş Arama', sub: '/search', icon: 'bi-search', action: () => { window.location.href = '/search'; } },
        { id: 'settings', label: 'Ayarlar', sub: '/settings', icon: 'bi-gear-fill', action: () => { window.location.href = '/settings'; } },
        { id: 'feedback', label: 'Geri Bildirim Gönder (Beta)', sub: '/settings?tab=feedback', icon: 'bi-megaphone-fill', action: () => { window.location.href = '/settings?tab=feedback'; } },
        { id: 'theme', label: 'Temayı Değiştir (Açık / Karanlık)', sub: 'Görünüm', icon: 'bi-circle-half', action: () => toggleTheme() }
    ];

    if (user) {
        list.splice(3, 0,
            { id: 'dm', label: 'Mesajları Aç', sub: 'Özel sohbetler', icon: 'bi-chat-dots-fill', action: () => openDmModal() },
            { id: 'profile', label: `Profilim (u/${user.username})`, sub: `${user.karma ?? 0} Karma`, icon: 'bi-person-fill', action: () => { window.location.href = profileUrl(user.username); } }
        );
    } else {
        list.push({ id: 'login', label: 'Giriş Yap / Kayıt Ol', sub: '/login', icon: 'bi-box-arrow-in-right', action: () => { window.location.href = '/login'; } });
    }

    return list;
}

function renderList(items) {
    const host = document.getElementById('cmdPaletteList');
    if (!host) return;
    currentItems = items;
    if (activeIdx >= items.length) activeIdx = 0;

    if (!items.length) {
        host.innerHTML = '<div class="text-center text-muted small py-4">Eşleşen komut veya sonuç bulunamadı.</div>';
        return;
    }

    host.innerHTML = items.map((item, idx) => `
        <button type="button" class="cmd-palette-item${idx === activeIdx ? ' active' : ''}" data-cmd-idx="${idx}">
            <span class="welcome-feature-icon" style="width:32px;height:32px;font-size:0.9rem;"><i class="bi ${escapeHtml(item.icon || 'bi-arrow-return-left')}" aria-hidden="true"></i></span>
            <span class="min-w-0 flex-grow-1 text-start">
                <span class="d-block fw-semibold small text-truncate">${escapeHtml(item.label)}</span>
                ${item.sub ? `<span class="d-block text-muted text-truncate" style="font-size:0.75rem;">${escapeHtml(item.sub)}</span>` : ''}
            </span>
            <i class="bi bi-arrow-return-left text-muted small" aria-hidden="true"></i>
        </button>
    `).join('');
}

function syncActiveClass() {
    const host = document.getElementById('cmdPaletteList');
    if (!host) return;
    host.querySelectorAll('.cmd-palette-item').forEach((el, idx) => {
        const isActive = idx === activeIdx;
        el.classList.toggle('active', isActive);
        if (isActive) el.scrollIntoView({ block: 'nearest' });
    });
}

function closePalette() {
    const overlay = document.getElementById('commandPaletteOverlay');
    if (overlay) overlay.classList.add('d-none');
}

function runItem(idx) {
    const item = currentItems[idx];
    if (!item) return;
    closePalette();
    item.action();
}

async function updateResults(query) {
    const q = query.trim().toLowerCase();
    const statics = buildStaticCommands().filter((c) =>
        !q || c.label.toLowerCase().includes(q) || (c.sub && c.sub.toLowerCase().includes(q))
    );
    activeIdx = 0;
    renderList(statics);

    if (q.length < 2) return;

    const seq = ++searchSeq;
    try {
        const [comms, users] = await Promise.all([
            apiFetch(`/communities?q=${encodeURIComponent(q)}&limit=4`, { auth: false }).catch(() => []),
            apiFetch(`/users/search?q=${encodeURIComponent(q)}&limit=4`, { auth: false }).catch(() => [])
        ]);
        if (seq !== searchSeq) return;

        const dynamicItems = [
            ...(Array.isArray(comms) ? comms : []).map((c) => ({
                id: `comm-${c.name}`,
                label: `n/${c.name}`,
                sub: `${c.display_name || c.name} · ${c.member_count || 0} üye`,
                icon: 'bi-people',
                action: () => { window.location.href = communityUrl(c.name); }
            })),
            ...(Array.isArray(users) ? users : []).map((u) => ({
                id: `user-${u.username}`,
                label: `u/${u.username}`,
                sub: `${u.karma ?? 0} Karma`,
                icon: 'bi-person-circle',
                action: () => { window.location.href = profileUrl(u.username); }
            }))
        ];

        renderList([...statics, ...dynamicItems]);
    } catch {
        // keep static matches
    }
}

function ensurePaletteDom() {
    if (document.getElementById('commandPaletteOverlay')) return;

    const html = `
    <div id="commandPaletteOverlay" class="cmd-palette-backdrop d-none" role="dialog" aria-modal="true" aria-label="Hızlı Komut Paleti">
        <div class="cmd-palette-dialog card">
            <div class="p-3 border-bottom d-flex align-items-center gap-2">
                <i class="bi bi-search text-primary" aria-hidden="true"></i>
                <input type="search" id="cmdPaletteInput" class="form-control border-0 bg-transparent shadow-none p-0" placeholder="Komut, topluluk (n/) veya kullanıcı (u/) ara..." autocomplete="off">
                <kbd class="search-kbd m-0">Esc</kbd>
            </div>
            <div id="cmdPaletteList" class="p-2 overflow-auto" style="max-height: 360px;"></div>
        </div>
    </div>`;

    document.body.insertAdjacentHTML('beforeend', html);

    const overlay = document.getElementById('commandPaletteOverlay');
    const input = document.getElementById('cmdPaletteInput');
    const list = document.getElementById('cmdPaletteList');

    overlay?.addEventListener('click', (e) => {
        if (e.target === overlay) closePalette();
    });

    list?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-cmd-idx]');
        if (!btn) return;
        runItem(Number(btn.dataset.cmdIdx));
    });

    input?.addEventListener('input', () => {
        clearTimeout(searchTimer);
        const val = input.value;
        searchTimer = setTimeout(() => {
            void updateResults(val);
        }, 180);
    });

    input?.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (currentItems.length) {
                activeIdx = (activeIdx + 1) % currentItems.length;
                syncActiveClass();
            }
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            if (currentItems.length) {
                activeIdx = (activeIdx - 1 + currentItems.length) % currentItems.length;
                syncActiveClass();
            }
        } else if (e.key === 'Enter') {
            e.preventDefault();
            runItem(activeIdx);
        } else if (e.key === 'Escape') {
            e.preventDefault();
            closePalette();
        }
    });
}

export function openCommandPalette() {
    ensurePaletteDom();
    const overlay = document.getElementById('commandPaletteOverlay');
    const input = document.getElementById('cmdPaletteInput');
    if (!overlay || !input) return;
    overlay.classList.remove('d-none');
    input.value = '';
    activeIdx = 0;
    void updateResults('');
    setTimeout(() => input.focus(), 10);
}

export function initCommandPalette() {
    if (initialized) return;
    initialized = true;

    document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
            e.preventDefault();
            const overlay = document.getElementById('commandPaletteOverlay');
            if (overlay && !overlay.classList.contains('d-none')) {
                closePalette();
            } else {
                openCommandPalette();
            }
        } else if (e.key === 'Escape') {
            closePalette();
        }
    });
}
