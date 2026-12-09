import { apiFetch } from '../api.js';
import { initAuth, getCurrentUser, refreshCurrentUser, requireAuthOrRedirect, logout } from '../state.js';
import { renderNavbar } from '../navbar.js';
import { getThemePreference, setTheme, getDensity, setDensity, getNsfwMode, setNsfwMode } from '../theme.js';
import { showToast } from '../toast.js';
import { confirmDialog } from '../confirm.js';
import { escapeHtml, safeUrl, formatRelativeTime } from '../sanitize.js';
import { profileUrl } from '../routes.js';
import { getPushState, subscribeToPush, unsubscribeFromPush, sendTestPush } from '../push.js';

const VALID_TABS = new Set(['account', 'appearance', 'notifications', 'privacy', 'feedback']);

const TAB_PANES = {
    account: 'settingsPaneAccount',
    appearance: 'settingsPaneAppearance',
    notifications: 'settingsPaneNotifications',
    privacy: 'settingsPanePrivacy',
    feedback: 'settingsPaneFeedback'
};

const CATEGORY_META = {
    bug: { label: 'Hata', cls: 'fb-cat-badge--bug', icon: 'bi-bug-fill' },
    feature: { label: 'Özellik', cls: 'fb-cat-badge--feature', icon: 'bi-lightbulb-fill' },
    ux: { label: 'Tasarım / UX', cls: 'fb-cat-badge--ux', icon: 'bi-layout-wtf' },
    other: { label: 'Genel', cls: 'fb-cat-badge--other', icon: 'bi-chat-square-text-fill' }
};

let activeTab = 'account';
let selectedRating = null;
let feedbackFilter = 'all';
let feedbackSort = 'new';
let feedbackLoadedOnce = false;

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
    if (!badge || !toggleBtn) return;

    const state = await getPushState();
    currentPushState = state;

    if (!state.supported) {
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
                desc.textContent = 'Bu tarayıcı Web Push bildirimlerini desteklemiyor.';
            }
        }
        toggleBtn.disabled = true;
        testBtn?.classList.add('d-none');
        return;
    }

    if (!state.serverEnabled) {
        badge.textContent = 'Sunucuda Pasif';
        badge.className = 'badge rounded-pill text-bg-secondary';
        if (desc) {
            desc.textContent = 'Sunucuda VAPID anahtarları yapılandırılmadığı için push bildirimleri şu an pasif.';
        }
        toggleBtn.disabled = true;
        testBtn?.classList.add('d-none');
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
        return;
    }

    toggleBtn.disabled = false;
    if (state.subscribed && state.permission === 'granted') {
        badge.textContent = 'Aktif';
        badge.className = 'badge rounded-pill text-bg-success';
        if (desc) {
            desc.textContent = 'Bu cihazda anlık push bildirimleri aktif. Takip ettiğin gönderilere yeni yorum geldiğinde ve DM aldığında bildirim alacaksın.';
        }
        toggleBtn.className = 'btn btn-soft btn-sm rounded-pill px-3 fw-semibold';
        toggleBtn.innerHTML = '<i class="bi bi-bell-slash me-1" aria-hidden="true"></i>Bildirimleri Kapat';
        testBtn?.classList.remove('d-none');
    } else {
        badge.textContent = 'Kapalı';
        badge.className = 'badge rounded-pill text-bg-secondary';
        if (desc) {
            desc.textContent = 'Takip ettiğin gönderilere gelen yeni yorumlar ve özel mesajlar (DM) için uygulama kapalıyken veya masaüstü sekmesi açıkken anlık bildirim al.';
        }
        toggleBtn.className = 'btn btn-primary btn-sm rounded-pill px-3 fw-semibold';
        toggleBtn.innerHTML = '<i class="bi bi-bell me-1" aria-hidden="true"></i>Bildirimleri Aç';
        testBtn?.classList.add('d-none');
    }
}

function updateStarUi(val) {
    selectedRating = val;
    document.querySelectorAll('[data-fb-rating]').forEach((btn) => {
        const r = Number(btn.dataset.fbRating);
        btn.classList.toggle('active', selectedRating !== null && r <= selectedRating);
    });
    const labelEl = document.getElementById('feedbackRatingLabel');
    const clearBtn = document.getElementById('clearFeedbackRatingBtn');
    if (labelEl) labelEl.textContent = selectedRating ? `${selectedRating} / 5` : 'Seçilmedi';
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
                            ${renderStarsBadge(item.rating)}
                            <span class="fw-bold">${escapeHtml(item.title)}</span>
                        </div>
                        ${item.can_delete ? `<button type="button" class="btn btn-link btn-sm text-danger p-0" data-fb-delete="${item.id}" title="Geri bildirimi sil" aria-label="Sil"><i class="bi bi-trash" aria-hidden="true"></i></button>` : ''}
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
            `/feedback?category=${encodeURIComponent(feedbackFilter)}&sort=${encodeURIComponent(feedbackSort)}`
        );
        renderFeedbackStats(res.stats);
        const items = res.items || [];
        if (!items.length) {
            container.innerHTML = '<div class="text-center text-muted small py-4 bg-soft rounded-4">Bu kategoride henüz geri bildirim yok. İlk geri bildirimi sen paylaş!</div>';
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
    const user = await initAuth({ requireAuth: false });
    renderNavbar();
    syncAppearanceCards();
    renderAccountAndPrivacy(user);
    prefillPageUrlFromReferrer();

    if (user) {
        void loadNotifPrefs();
        void refreshPushUi();
    }

    const initialTab = resolveInitialTab(user);
    activateTab(initialTab, { updateHistory: false });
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
        if (currentPushState?.subscribed) {
            await unsubscribeFromPush();
            showToast('Bu cihazda anlık bildirimler kapatıldı.', 'info');
        } else {
            await subscribeToPush();
            showToast('Anlık bildirimler açıldı! Artık takip ettiğin gönderi yorumları ve DM\'ler için bildirim alacaksın.', 'success');
        }
    } catch (err) {
        showToast(err.message || 'Bildirim ayarı güncellenemedi.', 'danger');
    } finally {
        await refreshPushUi();
    }
});

document.getElementById('pushTestBtn')?.addEventListener('click', async () => {
    const btn = document.getElementById('pushTestBtn');
    if (!btn) return;
    btn.disabled = true;
    try {
        const res = await sendTestPush();
        if (res?.sent > 0) {
            showToast('Test bildirimi gönderildi!', 'success');
        } else if (res?.configured === false) {
            showToast('Sunucuda VAPID anahtarları ayarlı değil.', 'warning');
        } else {
            showToast('Aktif push aboneliği bulunamadı. Bildirimleri kapatıp tekrar açmayı deneyin.', 'warning');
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

document.querySelectorAll('[data-fb-rating]').forEach((btn) => {
    btn.addEventListener('click', () => {
        updateStarUi(Number(btn.dataset.fbRating));
    });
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

document.getElementById('feedbackSortSelect')?.addEventListener('change', (e) => {
    feedbackSort = e.target.value === 'top' ? 'top' : 'new';
    void loadFeedbackList();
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
