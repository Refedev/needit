import { apiFetch } from '../api.js';
import { initAuth, getCurrentUser, refreshCurrentUser, requireAuthOrRedirect, logout } from '../state.js';
import { renderNavbar } from '../navbar.js';
import { getThemePreference, setTheme, getDensity, setDensity, getNsfwMode, setNsfwMode } from '../theme.js';
import { showToast } from '../toast.js';
import { confirmDialog } from '../confirm.js';
import { escapeHtml, safeUrl, formatRelativeTime } from '../sanitize.js';
import { profileUrl, communityUrl, postUrl } from '../routes.js';
import { getPushState, subscribeToPush, unsubscribeFromPush, sendTestPush, showBrowserNotification } from '../push.js';
import { initRealtime } from '../dm.js';
import { slugifyCommunityName } from '../createCommunityModal.js';

const VALID_TABS = new Set(['account', 'appearance', 'notifications', 'privacy', 'feedback', 'communities']);

const TAB_PANES = {
    account: 'settingsPaneAccount',
    appearance: 'settingsPaneAppearance',
    notifications: 'settingsPaneNotifications',
    privacy: 'settingsPanePrivacy',
    feedback: 'settingsPaneFeedback',
    communities: 'settingsPaneCommunities'
};

const CATEGORY_META = {
    bug: { label: 'Hata', cls: 'fb-cat-badge--bug', icon: 'bi-bug-fill' },
    feature: { label: 'Özellik', cls: 'fb-cat-badge--feature', icon: 'bi-lightbulb-fill' },
    ux: { label: 'Tasarım / UX', cls: 'fb-cat-badge--ux', icon: 'bi-layout-wtf' },
    other: { label: 'Genel', cls: 'fb-cat-badge--other', icon: 'bi-chat-square-text-fill' }
};

const STATUS_META = {
    open: { label: 'Açık', cls: 'fb-status-badge--open', icon: 'bi-circle' },
    reviewing: { label: 'İnceleniyor', cls: 'fb-status-badge--reviewing', icon: 'bi-search' },
    planned: { label: 'Planlandı', cls: 'fb-status-badge--planned', icon: 'bi-calendar-check' },
    completed: { label: 'Tamamlandı', cls: 'fb-status-badge--completed', icon: 'bi-check-circle-fill' }
};

let activeTab = 'account';
let selectedRating = null;
let feedbackFilter = 'all';
let feedbackStatusFilter = 'all';
let feedbackSort = 'new';
let feedbackLoadedOnce = false;
let modQueueFilter = 'open';
let studioSlugManuallyEdited = false;
let studioCheckSeq = 0;
let studioCheckTimer = null;
let studioSlugState = { value: '', available: false, pending: false };
let studioFormUnlocked = false;
let currentElig = null;

function resolveInitialTab(user) {
    const params = new URLSearchParams(window.location.search);
    const qTab = (params.get('tab') || '').toLowerCase();
    const hashTab = window.location.hash.replace(/^#/, '').toLowerCase();
    if (VALID_TABS.has(qTab)) return qTab;
    if (VALID_TABS.has(hashTab)) return hashTab;
    return user ? 'account' : 'feedback';
}

function activateTab(tabName, { updateHistory = true } = {}) {
    activeTab = VALID_TABS.has(tabName) ? tabName : 'account';

    document.querySelectorAll('[data-settings-tab]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.settingsTab === activeTab);
    });

    Object.entries(TAB_PANES).forEach(([name, id]) => {
        document.getElementById(id)?.classList.toggle('d-none', name !== activeTab);
    });

    if (updateHistory) {
        const url = new URL(window.location.href);
        url.searchParams.set('tab', activeTab);
        url.hash = '';
        window.history.replaceState({}, '', `${url.pathname}${url.search}`);
    }

    if (activeTab === 'communities') {
        const advEl = document.getElementById('settingsAdvancedDisclosure');
        if (advEl) advEl.open = true;
        void loadCommunityStudioState();
    }

    if (activeTab === 'feedback' && !feedbackLoadedOnce) {
        feedbackLoadedOnce = true;
        void loadFeedbackList();
    }
}

function syncAppearanceCards() {
    const themePref = getThemePreference();
    document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.themeChoice === themePref);
    });

    const viewMode = localStorage.getItem('needit_view_mode') || 'card';
    document.querySelectorAll('[data-view-choice]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.viewChoice === viewMode);
    });

    const density = getDensity();
    document.querySelectorAll('[data-density-choice]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.densityChoice === density);
    });

    const nsfw = getNsfwMode();
    document.querySelectorAll('[data-nsfw-choice]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.nsfwChoice === nsfw);
    });
}

function syncAccountPasswordUi(me) {
    const noPassword = me?.has_password === false;
    const currentWrap = document.getElementById('settingsCurrentPassWrap');
    const currentInput = document.getElementById('settingsCurrentPass');
    const hint = document.getElementById('settingsGoogleNoPassHint');
    const title = document.getElementById('settingsPasswordTitle');
    const btn = document.getElementById('settingsPasswordBtn');

    currentWrap?.classList.toggle('d-none', noPassword);
    hint?.classList.toggle('d-none', !noPassword);
    if (currentInput) {
        currentInput.required = !noPassword;
        if (noPassword) currentInput.value = '';
    }
    if (title) title.textContent = noPassword ? 'Şifre Oluştur' : 'Şifre Değiştir';
    if (btn) btn.textContent = noPassword ? 'Şifre Oluştur' : 'Şifreyi Güncelle';
}

function renderAccountAndPrivacy(user) {
    const isAuthed = Boolean(user);

    document.getElementById('accountGuestPrompt')?.classList.toggle('d-none', isAuthed);
    document.getElementById('accountAuthedContent')?.classList.toggle('d-none', !isAuthed);
    document.getElementById('notifGuestPrompt')?.classList.toggle('d-none', isAuthed);
    document.getElementById('settingsNotifForm')?.classList.toggle('d-none', !isAuthed);
    document.getElementById('privacyGuestPrompt')?.classList.toggle('d-none', isAuthed);
    document.getElementById('privacyAuthedContent')?.classList.toggle('d-none', !isAuthed);
    document.getElementById('commStudioGuestPrompt')?.classList.toggle('d-none', isAuthed);
    document.getElementById('commStudioAuthed')?.classList.toggle('d-none', !isAuthed);
    document.getElementById('feedbackGuestNameWrap')?.classList.toggle('d-none', isAuthed);

    if (!isAuthed) return;

    const avatarImg = document.getElementById('settingsAvatar');
    const avatarFb = document.getElementById('settingsAvatarFallback');
    const avatar = safeUrl(user.avatar_url);
    if (avatar && avatarImg && avatarFb) {
        avatarImg.src = avatar;
        avatarImg.classList.remove('d-none');
        avatarFb.classList.add('d-none');
    } else if (avatarFb) {
        avatarImg?.classList.add('d-none');
        avatarFb.classList.remove('d-none');
        avatarFb.textContent = (user.username || 'U').charAt(0).toUpperCase();
    }

    const usernameEl = document.getElementById('settingsUsername');
    if (usernameEl) usernameEl.textContent = `u/${user.username}`;
    const profileLink = document.getElementById('settingsProfileLink');
    if (profileLink) profileLink.href = profileUrl(user.username);

    document.getElementById('settingsGoogleBadge')?.classList.toggle('d-none', !user.google_linked);

    const emailBadge = document.getElementById('settingsEmailBadge');
    const resendBtn = document.getElementById('settingsResendVerifyBtn');
    const emailText = document.getElementById('settingsEmailText');
    const emailInput = document.getElementById('settingsEmailInput');
    if (emailText) emailText.textContent = user.email || 'E-posta tanımlanmadı';
    if (emailInput) emailInput.value = user.email || '';

    if (emailBadge) {
        if (!user.email) {
            emailBadge.textContent = 'Eklenmedi';
            emailBadge.className = 'badge rounded-pill bg-soft text-muted border';
            resendBtn?.classList.add('d-none');
        } else if (user.email_verified) {
            emailBadge.textContent = 'Doğrulandı';
            emailBadge.className = 'badge rounded-pill badge-pinned';
            resendBtn?.classList.add('d-none');
        } else {
            emailBadge.textContent = 'Doğrulanmadı';
            emailBadge.className = 'badge rounded-pill badge-locked';
            resendBtn?.classList.remove('d-none');
        }
    }

    const bioInput = document.getElementById('settingsBioInput');
    const bioCounter = document.getElementById('settingsBioCounter');
    if (bioInput) bioInput.value = user.bio || '';
    if (bioCounter) bioCounter.textContent = `${(user.bio || '').length} / 300`;

    syncAccountPasswordUi(user);
}

async function loadNotifPrefs() {
    try {
        const prefs = await apiFetch('/auth/me/notif-prefs');
        document.querySelectorAll('[data-settings-notif]').forEach((cb) => {
            const key = cb.dataset.settingsNotif;
            cb.checked = prefs[key] !== false;
        });
    } catch {
        // keep default checked state
    }
}

let currentPushState = null;

async function refreshPushUi() {
    const badge = document.getElementById('pushStatusBadge');
    const desc = document.getElementById('pushStatusDesc');
    const toggleBtn = document.getElementById('pushToggleBtn');
    const testBtn = document.getElementById('pushTestBtn');
    const braveHint = document.getElementById('pushBraveHint');
    if (!badge || !toggleBtn) return;

    const state = await getPushState();
    currentPushState = state;

    if (!state.desktopSupported) {
        if (state.iosNeedsInstall) {
            badge.textContent = 'PWA Gerekli (iOS)';
            badge.className = 'badge rounded-pill text-bg-warning';
            if (desc) {
                desc.textContent = 'iOS cihazlarda anlık bildirim alabilmek için Safari Paylaş menüsünden "Ana Ekrana Ekle" diyerek uygulamayı kurup açmalısın.';
            }
        } else {
            badge.textContent = 'Desteklenmiyor';
            badge.className = 'badge rounded-pill text-bg-secondary';
            if (desc) {
                desc.textContent = 'Bu tarayıcı anlık veya masaüstü bildirimlerini desteklemiyor.';
            }
        }
        toggleBtn.disabled = true;
        testBtn?.classList.add('d-none');
        braveHint?.classList.add('d-none');
        return;
    }

    if (state.permission === 'denied') {
        badge.textContent = 'Tarayıcıda Engelli';
        badge.className = 'badge rounded-pill text-bg-danger';
        if (desc) {
            desc.textContent = 'Bu site için bildirim izni engellenmiş. Tarayıcının adres çubuğundaki kilit/ayar simgesinden bildirim iznini açabilirsin.';
        }
        toggleBtn.disabled = true;
        testBtn?.classList.add('d-none');
        braveHint?.classList.toggle('d-none', !state.isBrave);
        return;
    }

    toggleBtn.disabled = false;
    if (state.mode === 'push') {
        badge.textContent = 'Aktif (Anlık Push)';
        badge.className = 'badge rounded-pill text-bg-success';
        if (desc) {
            desc.textContent = 'Bu cihazda arka plan Web Push bildirimleri aktif. Uygulama kapalıyken bile yeni yorum ve DM bildirimleri alacaksın.';
        }
        toggleBtn.className = 'btn btn-soft btn-sm rounded-pill px-3 fw-semibold';
        toggleBtn.innerHTML = '<i class="bi bi-bell-slash me-1" aria-hidden="true"></i>Bildirimleri Kapat';
        testBtn?.classList.remove('d-none');
        braveHint?.classList.add('d-none');
    } else if (state.mode === 'desktop') {
        badge.textContent = 'Aktif (Masaüstü Modu)';
        badge.className = 'badge rounded-pill text-bg-success';
        if (desc) {
            desc.textContent = state.isBrave
                ? 'Brave masaüstü modu aktif: Needit açıkken tüm bildirimler ve DM mesajları işletim sistemi bildirimi olarak düşer.'
                : 'Masaüstü bildirimleri aktif: Needit sekmesi açıkken anlık işletim sistemi bildirimleri alacaksın.';
        }
        toggleBtn.className = 'btn btn-soft btn-sm rounded-pill px-3 fw-semibold';
        toggleBtn.innerHTML = '<i class="bi bi-bell-slash me-1" aria-hidden="true"></i>Bildirimleri Kapat';
        testBtn?.classList.remove('d-none');
        braveHint?.classList.toggle('d-none', !state.isBrave);
    } else {
        badge.textContent = 'Kapalı';
        badge.className = 'badge rounded-pill text-bg-secondary';
        if (desc) {
            desc.textContent = 'Takip ettiğin gönderilere gelen yeni yorumlar ve özel mesajlar (DM) için anlık masaüstü/push bildirimlerini aç.';
        }
        toggleBtn.className = 'btn btn-primary btn-sm rounded-pill px-3 fw-semibold';
        toggleBtn.innerHTML = '<i class="bi bi-bell me-1" aria-hidden="true"></i>Bildirimleri Aç';
        testBtn?.classList.add('d-none');
        braveHint?.classList.toggle('d-none', !state.isBrave);
    }
}

let hoveredRating = null;

function renderStarVisuals() {
    const activeCutoff = hoveredRating !== null ? hoveredRating : selectedRating;
    document.querySelectorAll('[data-fb-rating]').forEach((btn) => {
        const r = Number(btn.dataset.fbRating);
        const lit = activeCutoff !== null && r <= activeCutoff;
        btn.classList.toggle('active', hoveredRating === null && selectedRating !== null && r <= selectedRating);
        btn.classList.toggle('is-hover-active', hoveredRating !== null && lit);
        btn.classList.toggle('is-hover-dim', hoveredRating !== null && !lit);
    });
    const labelEl = document.getElementById('feedbackRatingLabel');
    if (labelEl) {
        labelEl.textContent = activeCutoff ? `${activeCutoff} / 5` : 'Seçilmedi';
    }
}

function updateStarUi(val) {
    selectedRating = val;
    renderStarVisuals();
    const clearBtn = document.getElementById('clearFeedbackRatingBtn');
    clearBtn?.classList.toggle('d-none', selectedRating === null);
}

function renderFeedbackStats(stats) {
    if (!stats) return;
    ['all', 'bug', 'feature', 'ux', 'other'].forEach((k) => {
        const val = k === 'all' ? stats.total : stats[k];
        document.querySelectorAll(`[data-fb-count="${k}"]`).forEach((el) => {
            el.textContent = String(val ?? 0);
        });
    });
}

function renderStarsBadge(rating) {
    if (!rating) return '';
    const n = Math.max(1, Math.min(5, Number(rating)));
    const stars = Array.from({ length: n }, () => '<i class="bi bi-star-fill text-warning" aria-hidden="true"></i>').join('');
    return `<span class="d-inline-flex align-items-center gap-1 small" title="${n} / 5">${stars}</span>`;
}

function renderFeedbackItem(item) {
    const meta = CATEGORY_META[item.category] || CATEGORY_META.other;
    const statusKey = item.status || 'open';
    const statusMeta = STATUS_META[statusKey] || STATUS_META.open;
    const authorLabel = item.is_guest ? escapeHtml(item.author_username || 'Misafir') : `u/${escapeHtml(item.author_username)}`;
    const safePage = item.page_url ? safeUrl(item.page_url) || (item.page_url.startsWith('/') ? item.page_url : null) : null;
    const relTime = formatRelativeTime(item.created_at);

    return `
        <article class="feedback-item-card" data-feedback-id="${item.id}">
            <div class="d-flex align-items-start gap-3">
                <button type="button" class="fb-vote-btn${item.user_voted ? ' voted' : ''}" data-fb-vote="${item.id}" title="Destekle">
                    <i class="bi bi-caret-up-fill" aria-hidden="true"></i>
                    <span class="fb-vote-count">${Number(item.vote_count || 0)}</span>
                </button>
                <div class="min-w-0 flex-grow-1">
                    <div class="d-flex justify-content-between align-items-start gap-2 mb-1">
                        <div class="d-flex align-items-center flex-wrap gap-2">
                            <span class="badge rounded-pill ${meta.cls}"><i class="bi ${meta.icon} me-1" aria-hidden="true"></i>${meta.label}</span>
                            <span class="badge rounded-pill ${statusMeta.cls}"><i class="bi ${statusMeta.icon} me-1" aria-hidden="true"></i>${statusMeta.label}</span>
                            ${renderStarsBadge(item.rating)}
                            <span class="fw-bold">${escapeHtml(item.title)}</span>
                        </div>
                        <div class="d-flex align-items-center gap-2 flex-shrink-0">
                            ${item.can_manage_status ? `
                                <select class="form-select form-select-sm fb-status-select" data-fb-status-id="${item.id}" aria-label="Geri bildirim durumu">
                                    <option value="open" ${statusKey === 'open' ? 'selected' : ''}>Açık</option>
                                    <option value="reviewing" ${statusKey === 'reviewing' ? 'selected' : ''}>İnceleniyor</option>
                                    <option value="planned" ${statusKey === 'planned' ? 'selected' : ''}>Planlandı</option>
                                    <option value="completed" ${statusKey === 'completed' ? 'selected' : ''}>Tamamlandı</option>
                                </select>` : ''}
                            ${item.can_delete ? `<button type="button" class="btn btn-link btn-sm text-danger p-0" data-fb-delete="${item.id}" title="Geri bildirimi sil" aria-label="Sil"><i class="bi bi-trash" aria-hidden="true"></i></button>` : ''}
                        </div>
                    </div>
                    <p class="small mb-2 text-break" style="white-space: pre-line;">${escapeHtml(item.message)}</p>
                    <div class="d-flex align-items-center flex-wrap gap-2 small text-muted">
                        <span><i class="bi ${item.is_guest ? 'bi-person' : 'bi-person-check-fill text-primary'} me-1" aria-hidden="true"></i>${authorLabel}</span>
                        <span>&middot;</span>
                        <span>${escapeHtml(relTime)}</span>
                        ${safePage ? `<span>&middot;</span><code class="small px-2 py-0 rounded bg-soft border">${escapeHtml(item.page_url)}</code>` : ''}
                    </div>
                </div>
            </div>
        </article>
    `;
}

async function loadFeedbackList() {
    const container = document.getElementById('feedbackListContainer');
    if (!container) return;

    try {
        const res = await apiFetch(
            `/feedback?category=${encodeURIComponent(feedbackFilter)}&status=${encodeURIComponent(feedbackStatusFilter)}&sort=${encodeURIComponent(feedbackSort)}`
        );
        renderFeedbackStats(res.stats);
        const items = res.items || [];
        if (!items.length) {
            container.innerHTML = '<div class="text-center text-muted small py-4 bg-soft rounded-4">Bu filtrede henüz geri bildirim yok. İlk geri bildirimi sen paylaş!</div>';
            return;
        }
        container.innerHTML = items.map(renderFeedbackItem).join('');
    } catch {
        container.innerHTML = '<div class="alert alert-danger small mb-0">Geri bildirim listesi yüklenemedi.</div>';
    }
}

function prefillPageUrlFromReferrer() {
    const input = document.getElementById('feedbackPageUrl');
    if (!input || input.value) return;
    const params = new URLSearchParams(window.location.search);
    const fromParam = params.get('from');
    if (fromParam && fromParam.startsWith('/') && !fromParam.startsWith('//')) {
        input.value = fromParam;
        return;
    }
    try {
        if (document.referrer) {
            const ref = new URL(document.referrer);
            if (ref.origin === window.location.origin && !ref.pathname.startsWith('/settings')) {
                input.value = `${ref.pathname}${ref.search}`;
            }
        }
    } catch {
        // ignore invalid referrer
    }
}

(async () => {
    const cachedUser = getCurrentUser();
    renderNavbar();
    syncAppearanceCards();
    renderAccountAndPrivacy(cachedUser);
    prefillPageUrlFromReferrer();
    const initialTab = resolveInitialTab(cachedUser);
    activateTab(initialTab, { updateHistory: false });

    const user = await initAuth({ requireAuth: false });
    renderNavbar();
    renderAccountAndPrivacy(user);

    if (user) {
        initRealtime();
        void loadNotifPrefs();
        void refreshPushUi();
        if (!cachedUser || cachedUser.id !== user.id) {
            activateTab(resolveInitialTab(user), { updateHistory: false });
        }
    } else if (cachedUser) {
        activateTab(resolveInitialTab(null), { updateHistory: false });
    }
})();

document.querySelectorAll('[data-settings-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
        activateTab(btn.dataset.settingsTab);
    });
});

document.querySelectorAll('[data-switch-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
        activateTab(btn.dataset.switchTab);
    });
});

document.getElementById('jumpFeedbackBtn')?.addEventListener('click', () => {
    activateTab('feedback');
    document.getElementById('feedbackTitle')?.focus();
});

// Appearance actions
window.addEventListener('needit:themechange', () => {
    syncAppearanceCards();
});

document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
    btn.addEventListener('click', () => {
        const choice = btn.dataset.themeChoice;
        const resolved = setTheme(choice);
        syncAppearanceCards();
        const label = choice === 'system'
            ? `Sistem teması etkin (${resolved === 'dark' ? 'Koyu' : 'Açık'}).`
            : (resolved === 'dark' ? 'Obsidian Dark tema etkinleştirildi.' : 'Açık tema etkinleştirildi.');
        showToast(label, 'success');
    });
});

document.querySelectorAll('[data-view-choice]').forEach((btn) => {
    btn.addEventListener('click', () => {
        localStorage.setItem('needit_view_mode', btn.dataset.viewChoice === 'classic' ? 'classic' : 'card');
        syncAppearanceCards();
        showToast('Akış görünüm tercihi kaydedildi.', 'success');
    });
});

document.querySelectorAll('[data-density-choice]').forEach((btn) => {
    btn.addEventListener('click', () => {
        setDensity(btn.dataset.densityChoice);
        syncAppearanceCards();
        showToast('Yazı boyutu ve yoğunluk güncellendi.', 'success');
    });
});

document.querySelectorAll('[data-nsfw-choice]').forEach((btn) => {
    btn.addEventListener('click', () => {
        setNsfwMode(btn.dataset.nsfwChoice);
        syncAppearanceCards();
        showToast('NSFW görüntüleme tercihi kaydedildi.', 'success');
    });
});

document.getElementById('clearRecentSearchesBtn')?.addEventListener('click', () => {
    localStorage.removeItem('needit_recent_searches');
    showToast('Son aramalar temizlendi.', 'success');
});

document.getElementById('clearRecentPostsBtn')?.addEventListener('click', () => {
    localStorage.removeItem('needit_recent_posts');
    localStorage.removeItem('needit_visited_posts');
    showToast('Son gezilen gönderiler temizlendi.', 'success');
});

document.getElementById('clearPostDraftBtn')?.addEventListener('click', () => {
    localStorage.removeItem('needit_post_draft_v1');
    showToast('Gönderi taslağı temizlendi.', 'success');
});

// Account forms
const bioInputEl = document.getElementById('settingsBioInput');
bioInputEl?.addEventListener('input', () => {
    const counter = document.getElementById('settingsBioCounter');
    if (counter) counter.textContent = `${bioInputEl.value.length} / 300`;
});

document.getElementById('settingsBioForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const bio = bioInputEl.value.trim();
    try {
        await apiFetch('/users/me/bio', { method: 'PUT', body: { bio } });
        await refreshCurrentUser();
        renderAccountAndPrivacy(getCurrentUser());
        showToast('Biyografi güncellendi.', 'success');
    } catch (err) {
        showToast(err.message || 'Biyografi güncellenemedi.', 'danger');
    }
});

document.getElementById('settingsEmailForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('settingsEmailInput').value.trim();
    const password = document.getElementById('settingsEmailPassword').value;
    try {
        const res = await apiFetch('/auth/me/email', { method: 'PUT', body: { email, password } });
        document.getElementById('settingsEmailPassword').value = '';
        sessionStorage.removeItem('needit_verify_banner_dismissed');
        await refreshCurrentUser();
        renderNavbar();
        renderAccountAndPrivacy(getCurrentUser());
        showToast(res.message || 'E-posta güncellendi.', 'success');
    } catch (err) {
        showToast(err.message || 'E-posta güncellenemedi.', 'danger');
    }
});

document.getElementById('settingsResendVerifyBtn')?.addEventListener('click', async () => {
    const btn = document.getElementById('settingsResendVerifyBtn');
    if (btn) btn.disabled = true;
    try {
        const res = await apiFetch('/auth/resend-verification', { method: 'POST' });
        showToast(res.message || 'Doğrulama bağlantısı gönderildi.', 'success');
    } catch (err) {
        showToast(err.message || 'Gönderilemedi.', 'danger');
    } finally {
        setTimeout(() => {
            if (btn) btn.disabled = false;
        }, 4000);
    }
});

document.getElementById('settingsPasswordForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const currentPassword = document.getElementById('settingsCurrentPass').value;
    const newPassword = document.getElementById('settingsNewPass').value;
    const body = currentPassword ? { currentPassword, newPassword } : { newPassword };
    try {
        const res = await apiFetch('/auth/password', { method: 'PUT', body });
        e.target.reset();
        await refreshCurrentUser();
        syncAccountPasswordUi(getCurrentUser());
        showToast(res.message || 'Şifreniz güncellendi.', 'success');
    } catch (err) {
        showToast(err.message || 'Şifre güncellenemedi.', 'danger');
    }
});

// Notification preferences
document.getElementById('pushToggleBtn')?.addEventListener('click', async () => {
    const btn = document.getElementById('pushToggleBtn');
    if (!btn || btn.disabled) return;
    btn.disabled = true;
    try {
        if (currentPushState?.mode && currentPushState.mode !== 'off') {
            await unsubscribeFromPush();
            showToast('Bu cihazda anlık bildirimler kapatıldı.', 'info');
        } else {
            const res = await subscribeToPush();
            if (res?.mode === 'desktop') {
                showToast('Masaüstü bildirimleri açıldı! Sekme açıkken anlık işletim sistemi bildirimi alacaksın.', 'success');
            } else {
                showToast('Anlık push bildirimleri açıldı!', 'success');
            }
        }
    } catch (err) {
        showToast(err.message || 'Bildirim ayarı güncellenemedi.', 'danger');
    } finally {
        await refreshPushUi();
    }
});

document.getElementById('copyBravePrivacyUrlBtn')?.addEventListener('click', async () => {
    try {
        await navigator.clipboard.writeText('brave://settings/privacy');
        showToast('brave://settings/privacy panoya kopyalandı.', 'success');
    } catch {
        showToast('Adres: brave://settings/privacy', 'info');
    }
});

document.getElementById('pushTestBtn')?.addEventListener('click', async () => {
    const btn = document.getElementById('pushTestBtn');
    if (!btn) return;
    btn.disabled = true;
    try {
        if (currentPushState?.mode === 'push') {
            const res = await sendTestPush();
            if (res?.sent > 0) {
                showToast('Test bildirimi gönderildi!', 'success');
                return;
            }
        }
        const ok = await showBrowserNotification({
            title: 'Needit Masaüstü Test Bildirimi',
            body: 'Bildirimler bu tarayıcıda sorunsuz çalışıyor!',
            url: '/settings?tab=notifications',
            tag: 'needit-desktop-test'
        });
        if (ok) {
            showToast('Masaüstü test bildirimi gönderildi!', 'success');
        } else {
            showToast('Bildirim gösterilemedi. Tarayıcı ve işletim sistemi bildirim izinlerini kontrol et.', 'warning');
        }
    } catch (err) {
        showToast(err.message || 'Test bildirimi gönderilemedi.', 'danger');
    } finally {
        btn.disabled = false;
    }
});

document.getElementById('settingsNotifForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {};
    document.querySelectorAll('[data-settings-notif]').forEach((cb) => {
        body[cb.dataset.settingsNotif] = Boolean(cb.checked);
    });
    try {
        await apiFetch('/auth/me/notif-prefs', { method: 'PUT', body });
        showToast('Bildirim tercihleri kaydedildi.', 'success');
    } catch (err) {
        showToast(err.message || 'Tercihler kaydedilemedi.', 'danger');
    }
});

// Privacy & Data
document.getElementById('settingsExportBtn')?.addEventListener('click', async () => {
    try {
        const data = await apiFetch('/users/me/export');
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `needit-export-${data.profile?.username || 'user'}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        showToast('Verileriniz indirildi.', 'success');
    } catch (err) {
        showToast(err.message || 'Dışa aktarma başarısız.', 'danger');
    }
});

document.getElementById('settingsLogoutBtn')?.addEventListener('click', () => {
    void logout();
});

document.getElementById('settingsDeleteAccountForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const password = document.getElementById('settingsDeletePassword').value;
    const confirmed = await confirmDialog({
        title: 'Hesabı Kalıcı Sil',
        message: 'Hesabınız, gönderileriniz ve yorumlarınız kalıcı olarak silinecek. Devam etmek istiyor musunuz?',
        confirmLabel: 'Evet, Hesabı Sil',
        variant: 'danger'
    });
    if (!confirmed) return;
    try {
        await apiFetch('/auth/me', { method: 'DELETE', body: { password } });
        await logout();
    } catch (err) {
        showToast(err.message || 'Hesap silinemedi.', 'danger');
    }
});

// Feedback UI interactions
document.querySelectorAll('[data-fb-category]').forEach((btn) => {
    btn.addEventListener('click', () => {
        const cat = btn.dataset.fbCategory;
        document.getElementById('feedbackCategory').value = cat;
        document.querySelectorAll('[data-fb-category]').forEach((el) => {
            el.classList.toggle('active', el.dataset.fbCategory === cat);
        });
    });
});

const starsGroup = document.getElementById('feedbackStarsGroup');
document.querySelectorAll('[data-fb-rating]').forEach((btn) => {
    const val = Number(btn.dataset.fbRating);
    btn.addEventListener('click', () => {
        updateStarUi(val);
    });
    btn.addEventListener('mouseenter', () => {
        hoveredRating = val;
        renderStarVisuals();
    });
    btn.addEventListener('focus', () => {
        hoveredRating = val;
        renderStarVisuals();
    });
});

starsGroup?.addEventListener('mouseleave', () => {
    hoveredRating = null;
    renderStarVisuals();
});

starsGroup?.addEventListener('focusout', (e) => {
    if (!starsGroup.contains(e.relatedTarget)) {
        hoveredRating = null;
        renderStarVisuals();
    }
});

document.getElementById('clearFeedbackRatingBtn')?.addEventListener('click', () => {
    updateStarUi(null);
});

const fbMsgInput = document.getElementById('feedbackMessage');
fbMsgInput?.addEventListener('input', () => {
    const counter = document.getElementById('feedbackMsgCounter');
    if (counter) counter.textContent = `${fbMsgInput.value.length} / 2000`;
});

document.getElementById('feedbackForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = document.getElementById('feedbackSubmitBtn');
    const category = document.getElementById('feedbackCategory').value;
    const title = document.getElementById('feedbackTitle').value.trim();
    const message = fbMsgInput.value.trim();
    const page_url = document.getElementById('feedbackPageUrl').value.trim();
    const author_name = document.getElementById('feedbackAuthorName')?.value.trim() || '';

    if (submitBtn) submitBtn.disabled = true;
    try {
        await apiFetch('/feedback', {
            method: 'POST',
            auth: Boolean(getCurrentUser()),
            body: {
                category,
                title,
                message,
                page_url,
                rating: selectedRating,
                author_name
            }
        });
        document.getElementById('feedbackTitle').value = '';
        fbMsgInput.value = '';
        const counter = document.getElementById('feedbackMsgCounter');
        if (counter) counter.textContent = '0 / 2000';
        updateStarUi(null);
        showToast('Geri bildiriminiz alındı, teşekkürler!', 'success');
        feedbackLoadedOnce = true;
        await loadFeedbackList();
    } catch (err) {
        showToast(err.message || 'Geri bildirim gönderilemedi.', 'danger');
    } finally {
        if (submitBtn) submitBtn.disabled = false;
    }
});

document.querySelectorAll('[data-fb-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
        feedbackFilter = btn.dataset.fbFilter;
        document.querySelectorAll('[data-fb-filter]').forEach((el) => {
            el.classList.toggle('active', el.dataset.fbFilter === feedbackFilter);
        });
        void loadFeedbackList();
    });
});

document.getElementById('feedbackStatusSelect')?.addEventListener('change', (e) => {
    feedbackStatusFilter = e.target.value || 'all';
    void loadFeedbackList();
});

document.getElementById('feedbackSortSelect')?.addEventListener('change', (e) => {
    feedbackSort = e.target.value === 'top' ? 'top' : 'new';
    void loadFeedbackList();
});

document.getElementById('feedbackListContainer')?.addEventListener('change', async (e) => {
    const sel = e.target.closest('[data-fb-status-id]');
    if (!sel) return;
    const id = Number(sel.dataset.fbStatusId);
    const nextStatus = sel.value;
    sel.disabled = true;
    try {
        await apiFetch(`/feedback/${id}/status`, {
            method: 'PATCH',
            body: { status: nextStatus }
        });
        showToast('Geri bildirim durumu güncellendi.', 'success');
        await loadFeedbackList();
    } catch (err) {
        showToast(err.message || 'Durum güncellenemedi.', 'danger');
        await loadFeedbackList();
    } finally {
        sel.disabled = false;
    }
});

document.getElementById('feedbackListContainer')?.addEventListener('click', async (e) => {
    const voteBtn = e.target.closest('[data-fb-vote]');
    if (voteBtn) {
        if (!requireAuthOrRedirect()) return;
        const id = Number(voteBtn.dataset.fbVote);
        try {
            const res = await apiFetch(`/feedback/${id}/vote`, { method: 'POST' });
            voteBtn.classList.toggle('voted', Boolean(res.voted));
            const cnt = voteBtn.querySelector('.fb-vote-count');
            if (cnt) cnt.textContent = String(res.vote_count ?? 0);
        } catch (err) {
            showToast(err.message || 'Oy verilemedi.', 'danger');
        }
        return;
    }

    const delBtn = e.target.closest('[data-fb-delete]');
    if (delBtn) {
        const confirmed = await confirmDialog({
            title: 'Geri Bildirimi Sil',
            message: 'Bu geri bildirimi kalıcı olarak silmek istiyor musunuz?',
            confirmLabel: 'Evet, Sil',
            variant: 'danger'
        });
        if (!confirmed) return;
        const id = Number(delBtn.dataset.fbDelete);
        try {
            await apiFetch(`/feedback/${id}`, { method: 'DELETE' });
            showToast('Geri bildirim silindi.', 'success');
            await loadFeedbackList();
        } catch (err) {
            showToast(err.message || 'Geri bildirim silinemedi.', 'danger');
        }
    }
});

// Hidden Community Studio (Advanced)
function updateStudioPreview() {
    const name = (document.getElementById('studioCommName')?.value || '').trim() || 'ornek_topluluk';
    const title = (document.getElementById('studioCommDisplayName')?.value || '').trim() || 'Örnek Topluluk';
    const desc = (document.getElementById('studioCommDescription')?.value || '').trim() || 'Topluluk açıklaması burada görünür.';
    const color = document.getElementById('studioCommColor')?.value || '#4a76a8';

    const avatarEl = document.getElementById('studioCommPreviewAvatar');
    const slugEl = document.getElementById('studioCommPreviewSlug');
    const titleEl = document.getElementById('studioCommPreviewTitle');
    const descEl = document.getElementById('studioCommPreviewDesc');

    if (avatarEl) {
        avatarEl.style.backgroundColor = color;
        avatarEl.textContent = name.charAt(0).toUpperCase();
    }
    if (slugEl) slugEl.textContent = `n/${name}`;
    if (titleEl) titleEl.textContent = title;
    if (descEl) descEl.textContent = desc;
}

function syncStudioSubmitBtn() {
    const btn = document.getElementById('studioCommSubmitBtn');
    if (!btn) return;
    const raw = (document.getElementById('studioCommName')?.value || '').trim();
    const ok = Boolean(currentElig?.eligible) && /^[a-z0-9_]{3,24}$/.test(raw) && !studioSlugState.pending && studioSlugState.available;
    btn.disabled = !ok;
}

function setStudioSlugStatus(html, toneClass) {
    const el = document.getElementById('studioCommSlugStatus');
    if (!el) return;
    el.className = `small mt-1 ${toneClass}`;
    el.innerHTML = html;
}

async function runStudioSlugCheck(name) {
    const seq = ++studioCheckSeq;
    const clean = name.trim().toLowerCase();

    if (clean.length < 3) {
        studioSlugState = { value: clean, available: false, pending: false };
        setStudioSlugStatus('En az 3 karakter olmalıdır.', 'text-muted');
        syncStudioSubmitBtn();
        return;
    }
    if (!/^[a-z0-9_]{3,24}$/.test(clean)) {
        studioSlugState = { value: clean, available: false, pending: false };
        setStudioSlugStatus('<i class="bi bi-exclamation-circle me-1" aria-hidden="true"></i>Yalnızca küçük harf, rakam ve alt çizgi (_).', 'comm-slug-err');
        syncStudioSubmitBtn();
        return;
    }

    studioSlugState = { value: clean, available: false, pending: true };
    setStudioSlugStatus('<i class="bi bi-hourglass-split me-1" aria-hidden="true"></i>Kontrol ediliyor...', 'text-muted');
    syncStudioSubmitBtn();

    try {
        const res = await apiFetch(`/communities/available?name=${encodeURIComponent(clean)}`, { auth: false });
        if (seq !== studioCheckSeq) return;
        studioSlugState = { value: clean, available: Boolean(res.available), pending: false };
        if (res.available) {
            setStudioSlugStatus('<i class="bi bi-check-circle-fill me-1" aria-hidden="true"></i>Bu topluluk kısa adı müsait!', 'comm-slug-ok');
        } else {
            setStudioSlugStatus(`<i class="bi bi-x-circle-fill me-1" aria-hidden="true"></i>${escapeHtml(res.reason || 'Kullanılamaz.')}`, 'comm-slug-err');
        }
    } catch {
        if (seq !== studioCheckSeq) return;
        studioSlugState = { value: clean, available: true, pending: false };
        setStudioSlugStatus('Yalnızca küçük harf, rakam ve alt çizgi (_).', 'text-muted');
    }
    syncStudioSubmitBtn();
}

function scheduleStudioSlugCheck(val) {
    clearTimeout(studioCheckTimer);
    studioCheckTimer = setTimeout(() => {
        void runStudioSlugCheck(val);
    }, 220);
}

function syncStudioGateUi() {
    const overallBadge = document.getElementById('commEligOverallBadge');
    const karmaBadge = document.getElementById('commEligKarmaBadge');
    const karmaBar = document.getElementById('commEligKarmaBar');
    const karmaText = document.getElementById('commEligKarmaText');
    const ageBadge = document.getElementById('commEligAgeBadge');
    const ageBar = document.getElementById('commEligAgeBar');
    const ageText = document.getElementById('commEligAgeText');
    const lockedNotice = document.getElementById('commIneligibleNotice');
    const lockedReason = document.getElementById('commIneligibleReason');
    const unlockGate = document.getElementById('commUnlockGate');
    const formWrap = document.getElementById('commStudioFormWrap');

    if (!currentElig) return;

    const { karma, minKarma, karmaOk, karmaRemaining, accountAgeDays, minAccountAgeDays, ageOk, daysRemaining, eligible } = currentElig;
    const karmaPct = minKarma <= 0 ? 100 : Math.min(100, Math.round((karma / minKarma) * 100));
    const agePct = minAccountAgeDays <= 0 ? 100 : Math.min(100, Math.round((accountAgeDays / minAccountAgeDays) * 100));

    if (karmaBadge) {
        karmaBadge.textContent = `${karma} / ${minKarma}`;
        karmaBadge.className = `comm-elig-badge ${karmaOk ? 'comm-elig-badge--ok' : 'comm-elig-badge--locked'}`;
    }
    if (karmaBar) karmaBar.style.width = `${karmaPct}%`;
    if (karmaText) {
        karmaText.textContent = karmaOk
            ? 'Karma gereksinimi karşılandı.'
            : `${karmaRemaining} karma daha kazanmalısın.`;
    }

    if (ageBadge) {
        ageBadge.textContent = `${accountAgeDays} / ${minAccountAgeDays} gün`;
        ageBadge.className = `comm-elig-badge ${ageOk ? 'comm-elig-badge--ok' : 'comm-elig-badge--locked'}`;
    }
    if (ageBar) ageBar.style.width = `${agePct}%`;
    if (ageText) {
        ageText.textContent = ageOk
            ? 'Hesap yaşı gereksinimi karşılandı.'
            : `${daysRemaining} gün daha beklemelisin.`;
    }

    if (overallBadge) {
        overallBadge.textContent = eligible ? 'Koşullar Sağlandı' : 'Kilitli';
        overallBadge.className = `badge rounded-pill ${eligible ? 'badge-pinned' : 'badge-locked'}`;
    }

    if (!eligible) {
        studioFormUnlocked = false;
        const missing = [];
        if (!karmaOk) missing.push(`${karmaRemaining} karma`);
        if (!ageOk) missing.push(`${daysRemaining} gün hesap yaşı`);
        if (lockedReason) {
            lockedReason.textContent = `Yeni topluluk kurma formunu açabilmek için ${missing.join(' ve ')} daha gerekiyor.`;
        }
        lockedNotice?.classList.remove('d-none');
        unlockGate?.classList.add('d-none');
        formWrap?.classList.add('d-none');
    } else {
        lockedNotice?.classList.add('d-none');
        unlockGate?.classList.toggle('d-none', studioFormUnlocked);
        formWrap?.classList.toggle('d-none', !studioFormUnlocked);
    }
    syncStudioSubmitBtn();
}

function renderManagedCommunities(list) {
    const section = document.getElementById('commManagedSection');
    const host = document.getElementById('commManagedList');
    if (!section || !host) return;

    const managed = (Array.isArray(list) ? list : []).filter((c) => c.role === 'admin' || c.role === 'moderator');
    if (!managed.length) {
        section.classList.add('d-none');
        host.innerHTML = '';
        return;
    }

    section.classList.remove('d-none');
    host.innerHTML = managed.map((c) => `
        <a href="${communityUrl(c.name)}" class="comm-managed-row">
            <span class="community-avatar flex-shrink-0" style="width:32px;height:32px;font-size:0.85rem;background-color:${escapeHtml(c.banner_color || '#4a76a8')};">${escapeHtml(c.name.charAt(0).toUpperCase())}</span>
            <span class="min-w-0 flex-grow-1">
                <span class="d-block fw-semibold small text-truncate">n/${escapeHtml(c.name)} &middot; ${escapeHtml(c.display_name)}</span>
            </span>
            <span class="badge rounded-pill ${c.role === 'admin' ? 'badge-oc' : 'badge-mod'}">${c.role === 'admin' ? 'Kurucu' : 'Mod'}</span>
        </a>
    `).join('');
}

function renderCentralModQueue(data) {
    const section = document.getElementById('centralModQueueSection');
    const listEl = document.getElementById('centralModQueueList');
    const openBadge = document.getElementById('modQueueOpenBadge');
    if (!section || !listEl) return;

    if (!data || Number(data.managedCount || 0) === 0) {
        section.classList.add('d-none');
        listEl.innerHTML = '';
        return;
    }

    section.classList.remove('d-none');
    const openCount = Number(data.openCount || 0);
    if (openBadge) {
        openBadge.textContent = `${openCount} açık`;
        openBadge.className = `badge rounded-pill ${openCount > 0 ? 'badge-locked' : 'badge-pinned'}`;
    }

    const reports = Array.isArray(data.reports) ? data.reports : [];
    if (!reports.length) {
        listEl.innerHTML = '<div class="text-muted small py-3 bg-soft rounded-4 text-center">Bu görünümde şikayet kaydı bulunmuyor.</div>';
        return;
    }

    listEl.innerHTML = reports.map((r) => {
        const snippet = r.target_type === 'post'
            ? (r.post_title || '[gönderi]')
            : (r.comment_content || '[silinmiş yorum]');
        const postHref = r.post_id
            ? postUrl({ id: r.post_id, community_name: r.community_name, title: r.post_title })
            : communityUrl(r.community_name);
        const statusCls = r.status === 'open' ? 'karma-pill' : (r.status === 'resolved' ? 'badge-pinned' : 'bg-secondary');
        const statusText = r.status === 'open' ? 'Açık' : (r.status === 'resolved' ? 'Çözüldü' : 'Reddedildi');
        return `
            <article class="mod-queue-card" data-mod-report-id="${r.id}">
                <div class="d-flex justify-content-between align-items-start flex-wrap gap-2 mb-1">
                    <div class="d-flex align-items-center flex-wrap gap-1">
                        <a href="${communityUrl(r.community_name)}" class="badge rounded-pill text-decoration-none" style="background-color:${escapeHtml(r.community_banner_color || '#4a76a8')};color:#fff;">n/${escapeHtml(r.community_name)}</a>
                        <span class="badge rounded-pill bg-soft text-body border">${r.target_type === 'post' ? 'Gönderi' : 'Yorum'}</span>
                        <span class="badge rounded-pill ${statusCls}">${statusText}</span>
                    </div>
                    <a href="${postHref}" class="small text-decoration-none fw-semibold">İçeriğe Git &rarr;</a>
                </div>
                <div class="small fw-semibold mb-1">Sebep: ${escapeHtml(r.reason)}</div>
                <div class="small text-muted text-truncate mb-2">${escapeHtml(snippet)}</div>
                <div class="d-flex justify-content-between align-items-center flex-wrap gap-2">
                    <span class="small text-muted">
                        Raporlayan: u/${escapeHtml(r.reporter_username)}
                        ${r.target_author ? ` &middot; Yazar: u/${escapeHtml(r.target_author)}` : ''}
                        &middot; ${escapeHtml(formatRelativeTime(r.created_at))}
                    </span>
                    ${r.status === 'open' ? `
                    <div class="d-flex align-items-center flex-wrap gap-2">
                        <button type="button" class="btn btn-sm btn-danger rounded-pill px-3" data-mod-action="remove" data-mod-comm="${escapeHtml(r.community_name)}" data-mod-id="${r.id}">İçeriği Kaldır</button>
                        <button type="button" class="btn btn-sm btn-soft rounded-pill px-3" data-mod-action="dismiss" data-mod-comm="${escapeHtml(r.community_name)}" data-mod-id="${r.id}">Reddet</button>
                        ${r.target_author ? `
                        <button type="button" class="btn btn-sm btn-outline-danger rounded-pill px-3" data-mod-action="ban" data-mod-comm="${escapeHtml(r.community_name)}" data-mod-id="${r.id}" data-mod-author="${escapeHtml(r.target_author)}">Yasakla</button>` : ''}
                    </div>` : ''}
                </div>
            </article>`;
    }).join('');
}

async function loadCentralModQueue(filter = modQueueFilter) {
    try {
        const data = await apiFetch(`/communities/mod/queue?status=${encodeURIComponent(filter)}`);
        renderCentralModQueue(data);
    } catch {
        document.getElementById('centralModQueueSection')?.classList.add('d-none');
    }
}

async function loadCommunityStudioState() {
    const user = getCurrentUser();
    if (!user) return;
    try {
        const [elig, myComms, queueData] = await Promise.all([
            apiFetch('/communities/eligibility'),
            apiFetch('/communities/my/list'),
            apiFetch(`/communities/mod/queue?status=${encodeURIComponent(modQueueFilter)}`).catch(() => null)
        ]);
        currentElig = elig;
        syncStudioGateUi();
        renderManagedCommunities(myComms);
        renderCentralModQueue(queueData);
    } catch (err) {
        showToast(err.message || 'Topluluk alanı yüklenemedi.', 'danger');
    }
}

document.getElementById('modQueueFilterPills')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mod-queue-filter]');
    if (!btn) return;
    modQueueFilter = btn.dataset.modQueueFilter === 'all' ? 'all' : 'open';
    document.querySelectorAll('#modQueueFilterPills [data-mod-queue-filter]').forEach((b) => {
        b.classList.toggle('active', b === btn);
    });
    void loadCentralModQueue(modQueueFilter);
});

document.getElementById('centralModQueueList')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-mod-action]');
    if (!btn || btn.disabled) return;
    const action = btn.dataset.modAction;
    const comm = btn.dataset.modComm;
    const reportId = Number(btn.dataset.modId);
    const author = btn.dataset.modAuthor;

    if (action === 'ban') {
        const confirmed = await confirmDialog({
            title: 'Kullanıcıyı Topluluktan Yasakla',
            message: `u/${author} kullanıcısını n/${comm} topluluğundan yasaklamak ve şikayeti çözmek istiyor musunuz?`,
            confirmLabel: 'Yasakla',
            variant: 'danger'
        });
        if (!confirmed) return;
        btn.disabled = true;
        try {
            await apiFetch(`/communities/${encodeURIComponent(comm)}/bans`, {
                method: 'POST',
                body: { username: author, reason: 'Merkezi moderatör kuyruğu kararı' }
            });
            await apiFetch(`/communities/${encodeURIComponent(comm)}/reports/${reportId}`, {
                method: 'PUT',
                body: { status: 'resolved', action: 'remove' }
            });
            showToast(`u/${author} yasaklandı ve içerik kaldırıldı.`, 'success');
            await loadCentralModQueue(modQueueFilter);
        } catch (err) {
            showToast(err.message || 'İşlem başarısız.', 'danger');
            btn.disabled = false;
        }
        return;
    }

    btn.disabled = true;
    try {
        await apiFetch(`/communities/${encodeURIComponent(comm)}/reports/${reportId}`, {
            method: 'PUT',
            body: {
                status: action === 'remove' ? 'resolved' : 'dismissed',
                action: action === 'remove' ? 'remove' : 'none'
            }
        });
        showToast(action === 'remove' ? 'İçerik kaldırıldı.' : 'Şikayet reddedildi.', 'success');
        await loadCentralModQueue(modQueueFilter);
    } catch (err) {
        showToast(err.message || 'İşlem başarısız.', 'danger');
        btn.disabled = false;
    }
});

document.getElementById('commGuidelinesAgree')?.addEventListener('change', (e) => {
    const btn = document.getElementById('unlockCommFormBtn');
    if (btn) btn.disabled = !e.target.checked;
});

document.getElementById('unlockCommFormBtn')?.addEventListener('click', () => {
    if (!currentElig?.eligible) return;
    studioFormUnlocked = true;
    syncStudioGateUi();
    updateStudioPreview();
    document.getElementById('studioCommDisplayName')?.focus();
});

document.getElementById('closeCommStudioFormBtn')?.addEventListener('click', () => {
    studioFormUnlocked = false;
    const agree = document.getElementById('commGuidelinesAgree');
    const unlockBtn = document.getElementById('unlockCommFormBtn');
    if (agree) agree.checked = false;
    if (unlockBtn) unlockBtn.disabled = true;
    syncStudioGateUi();
});

document.getElementById('studioCommDisplayName')?.addEventListener('input', (e) => {
    const slugEl = document.getElementById('studioCommName');
    if (!studioSlugManuallyEdited && slugEl) {
        slugEl.value = slugifyCommunityName(e.target.value);
        scheduleStudioSlugCheck(slugEl.value);
    }
    updateStudioPreview();
});

document.getElementById('studioCommName')?.addEventListener('input', (e) => {
    studioSlugManuallyEdited = true;
    e.target.value = e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '');
    updateStudioPreview();
    scheduleStudioSlugCheck(e.target.value);
});

document.getElementById('studioCommDescription')?.addEventListener('input', updateStudioPreview);

document.getElementById('studioCommColor')?.addEventListener('input', (e) => {
    const hex = String(e.target.value || '').toLowerCase();
    document.querySelectorAll('[data-studio-swatch]').forEach((b) => {
        b.classList.toggle('active', b.dataset.studioSwatch.toLowerCase() === hex);
    });
    updateStudioPreview();
});

document.getElementById('studioCommSwatches')?.addEventListener('click', (e) => {
    const swatch = e.target.closest('[data-studio-swatch]');
    if (!swatch) return;
    const hex = swatch.dataset.studioSwatch;
    const colorInput = document.getElementById('studioCommColor');
    if (colorInput) colorInput.value = hex;
    document.querySelectorAll('[data-studio-swatch]').forEach((b) => {
        b.classList.toggle('active', b === swatch);
    });
    updateStudioPreview();
});

document.getElementById('studioCreateCommunityForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('studioCommSubmitBtn');
    const displayName = document.getElementById('studioCommDisplayName').value.trim();
    const name = document.getElementById('studioCommName').value.trim().toLowerCase();
    const description = document.getElementById('studioCommDescription').value.trim();
    const banner_color = document.getElementById('studioCommColor').value;

    if (btn) btn.disabled = true;
    try {
        const created = await apiFetch('/communities', {
            method: 'POST',
            body: { name, display_name: displayName, description, banner_color }
        });
        showToast(`n/${created.name} topluluğu oluşturuldu!`, 'success');
        window.location.href = communityUrl(created.name);
    } catch (err) {
        showToast(err.message || 'Topluluk oluşturulamadı.', 'danger');
        syncStudioSubmitBtn();
    }
});
