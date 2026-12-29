import { apiFetch } from '../api.js';
import { initAuth, logout } from '../state.js';
import { toggleTheme, syncThemeIcons } from '../theme.js';
import { escapeHtml, safeUrl } from '../sanitize.js';

const step1El = document.getElementById('welcomeStep1');
const step2El = document.getElementById('welcomeStep2');
const stepPill1 = document.getElementById('stepPill1');
const stepPill2 = document.getElementById('stepPill2');
const usernameInput = document.getElementById('welcomeUsername');
const usernameStatus = document.getElementById('usernameStatus');
const suggestionsBox = document.getElementById('usernameSuggestions');
const bioInput = document.getElementById('welcomeBio');
const bioCounter = document.getElementById('bioCharCounter');
const nextBtn = document.getElementById('welcomeNextBtn');
const quickFinishBtn = document.getElementById('quickFinishBtn');
const backBtn = document.getElementById('welcomeBackBtn');
const skipCommBtn = document.getElementById('welcomeSkipCommBtn');
const finishBtn = document.getElementById('welcomeFinishBtn');
const commGrid = document.getElementById('welcomeCommunityGrid');
const selectedCountBadge = document.getElementById('selectedCommCount');
const welcomeAlert = document.getElementById('welcomeAlert');

let currentUser = null;
let starterCommunities = [];
const selectedCommunities = new Set();
let isCommunitiesOnlyMode = false;
let checkSeq = 0;
let checkTimer = null;
let usernameCheckState = { value: '', available: true, pending: false };

function getNextUrl() {
    const params = new URLSearchParams(window.location.search);
    const next = params.get('next');
    if (next && next.startsWith('/') && !next.startsWith('//')) {
        return next;
    }
    return '/';
}

function showWelcomeAlert(msg, type = 'danger') {
    if (!welcomeAlert) return;
    welcomeAlert.className = `alert alert-${type} mt-3 mb-0`;
    welcomeAlert.textContent = msg;
    welcomeAlert.classList.remove('d-none');
}

function hideWelcomeAlert() {
    welcomeAlert?.classList.add('d-none');
}

function setStep(stepNum) {
    hideWelcomeAlert();
    const isStep1 = stepNum === 1;
    step1El?.classList.toggle('d-none', !isStep1);
    step2El?.classList.toggle('d-none', isStep1);
    stepPill1?.classList.toggle('active', isStep1);
    stepPill2?.classList.toggle('active', !isStep1);
}

function updateLivePreview() {
    const raw = (usernameInput?.value || currentUser?.username || 'kullanici').trim() || 'kullanici';
    const bio = (bioInput?.value || '').trim();
    const handleEl = document.getElementById('previewCardHandle');
    const bioEl = document.getElementById('previewCardBio');
    const fallbackEl = document.getElementById('previewCardFallback');
    if (handleEl) handleEl.textContent = `u/${raw}`;
    if (bioEl) bioEl.textContent = bio || 'Needit topluluğunda yeni üye';
    if (fallbackEl) fallbackEl.textContent = raw.charAt(0).toUpperCase();
    if (bioCounter) bioCounter.textContent = `${(bioInput?.value || '').length} / 300`;
}

function renderAvatars(user) {
    const avatar = safeUrl(user.avatar_url);
    const letter = (user.username || 'N').charAt(0).toUpperCase();
    [
        ['welcomeHeroAvatar', 'welcomeHeroFallback'],
        ['previewCardAvatar', 'previewCardFallback']
    ].forEach(([imgId, fbId]) => {
        const img = document.getElementById(imgId);
        const fb = document.getElementById(fbId);
        if (avatar && img && fb) {
            img.src = avatar;
            img.classList.remove('d-none');
            fb.classList.add('d-none');
        } else if (fb) {
            img?.classList.add('d-none');
            fb.classList.remove('d-none');
            fb.textContent = letter;
        }
    });
    const emailEl = document.getElementById('welcomeEmail');
    if (emailEl) emailEl.textContent = user.email || 'Google hesabı';
}

function buildSuggestionList(baseName) {
    const cleaned = String(baseName || 'needit_uye')
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, '_')
        .replace(/_+[a-f0-9]{4}$/i, '')
        .replace(/^_+|_+$/g, '');
    const stem = (cleaned.length >= 3 ? cleaned : 'needit').slice(0, 17);
    const rand2 = () => String(Math.floor(10 + Math.random() * 89));
    const rand3 = () => String(Math.floor(100 + Math.random() * 899));
    const candidates = [
        `${stem}_${rand2()}`,
        `${stem}_tr`,
        `${stem}_dev`,
        `${stem}_${rand3()}`
    ];
    return [...new Set(candidates.map((c) => c.slice(0, 24)).filter((c) => /^[a-zA-Z0-9_]{3,24}$/.test(c)))];
}

function renderSuggestions(baseName) {
    if (!suggestionsBox) return;
    const list = buildSuggestionList(baseName);
    suggestionsBox.innerHTML = list
        .map((name) => `<button type="button" class="welcome-suggestion-chip" data-suggest-name="${escapeHtml(name)}">u/${escapeHtml(name)}</button>`)
        .join('');
}

function setStatus(html, toneClass) {
    if (!usernameStatus) return;
    usernameStatus.className = `small mt-1 ${toneClass}`;
    usernameStatus.innerHTML = html;
}

function syncNextButtonState() {
    if (!nextBtn) return;
    const raw = (usernameInput?.value || '').trim();
    const formatOk = /^[a-zA-Z0-9_]{3,24}$/.test(raw);
    const canContinue = formatOk && !usernameCheckState.pending && usernameCheckState.available;
    nextBtn.disabled = !canContinue;
}

async function runAvailabilityCheck(value) {
    const seq = ++checkSeq;
    const trimmed = value.trim();

    if (trimmed.length < 3) {
        usernameCheckState = { value: trimmed, available: false, pending: false };
        setStatus('<i class="bi bi-info-circle me-1" aria-hidden="true"></i>En az 3 karakter girin.', 'text-muted');
        syncNextButtonState();
        return;
    }
    if (!/^[a-zA-Z0-9_]{3,24}$/.test(trimmed)) {
        usernameCheckState = { value: trimmed, available: false, pending: false };
        setStatus('<i class="bi bi-exclamation-circle me-1" aria-hidden="true"></i>Yalnızca harf, rakam ve alt çizgi (_) kullanabilirsiniz.', 'text-danger');
        syncNextButtonState();
        return;
    }

    usernameCheckState = { value: trimmed, available: false, pending: true };
    setStatus('<i class="bi bi-hourglass-split me-1" aria-hidden="true"></i>Kullanılabilirlik kontrol ediliyor...', 'text-muted');
    syncNextButtonState();

    try {
        const res = await apiFetch(`/auth/username-available?username=${encodeURIComponent(trimmed)}`);
        if (seq !== checkSeq) return;
        usernameCheckState = { value: trimmed, available: Boolean(res.available), pending: false };
        if (res.available) {
            const msg = res.isCurrent ? 'Mevcut önerilen kullanıcı adınız.' : 'Bu kullanıcı adı müsait!';
            setStatus(`<i class="bi bi-check-circle-fill me-1" aria-hidden="true"></i>${msg}`, 'text-success');
        } else {
            setStatus(`<i class="bi bi-x-circle-fill me-1" aria-hidden="true"></i>${escapeHtml(res.reason || 'Bu kullanıcı adı kullanılamaz.')}`, 'text-danger');
        }
    } catch {
        if (seq !== checkSeq) return;
        usernameCheckState = { value: trimmed, available: true, pending: false };
        setStatus('Kontrol sırasında hata oluştu; devam ettiğinizde doğrulanacak.', 'text-muted');
    }
    syncNextButtonState();
}

function scheduleAvailabilityCheck(value) {
    clearTimeout(checkTimer);
    checkTimer = setTimeout(() => {
        void runAvailabilityCheck(value);
    }, 240);
}

function renderCommunities() {
    if (!commGrid) return;
    if (!starterCommunities.length) {
        commGrid.innerHTML = '<div class="col-12 text-center text-muted small py-3">Henüz kurulmuş topluluk bulunmuyor. Ana akışa geçip ilk topluluğu sen kurabilirsin!</div>';
        return;
    }

    commGrid.innerHTML = starterCommunities.map((c) => {
        const isSelected = selectedCommunities.has(c.name);
        const color = /^#[0-9a-fA-F]{6}$/.test(c.banner_color || '') ? c.banner_color : '#3b76f6';
        return `
            <div class="col-12 col-sm-6">
                <button type="button" class="welcome-comm-card w-100 text-start${isSelected ? ' selected' : ''}" data-comm-name="${escapeHtml(c.name)}">
                    <div class="d-flex align-items-center gap-2 mb-1">
                        <span class="comm-badge-dot" style="background-color: ${escapeHtml(color)}; width: 12px; height: 12px;"></span>
                        <span class="fw-bold small text-truncate">n/${escapeHtml(c.name)}</span>
                        <i class="bi ${isSelected ? 'bi-check-circle-fill text-primary' : 'bi-plus-circle text-muted'} ms-auto" aria-hidden="true"></i>
                    </div>
                    <div class="small text-muted text-truncate">${escapeHtml(c.display_name || c.name)}</div>
                    <div class="small text-muted mt-1" style="font-size: 0.74rem;">${Number(c.member_count || 0)} üye · ${Number(c.post_count || 0)} gönderi</div>
                </button>
            </div>
        `;
    }).join('');

    if (selectedCountBadge) {
        selectedCountBadge.textContent = `${selectedCommunities.size} seçildi`;
    }
}

async function submitOnboarding({ username, bio, skipCommunities = false }) {
    hideWelcomeAlert();
    const btns = [nextBtn, quickFinishBtn, skipCommBtn, finishBtn];
    btns.forEach((b) => { if (b) b.disabled = true; });

    try {
        const res = await apiFetch('/auth/onboarding', {
            method: 'POST',
            body: {
                username,
                bio,
                communities: skipCommunities ? [] : [...selectedCommunities]
            }
        });
        if (res && res.token && res.user) {
            localStorage.setItem('token', res.token);
            localStorage.setItem('user', JSON.stringify(res.user));
        }
        window.location.replace(getNextUrl());
    } catch (err) {
        if (err.status === 409 || err.status === 400) {
            setStep(1);
            void runAvailabilityCheck(username);
        }
        showWelcomeAlert(err.message || 'Profil tamamlanamadı. Lütfen tekrar deneyin.');
        btns.forEach((b) => { if (b) b.disabled = false; });
        syncNextButtonState();
    }
}

(async () => {
    syncThemeIcons();
    document.getElementById('themeToggleBtn')?.addEventListener('click', toggleTheme);
    document.getElementById('welcomeLogoutBtn')?.addEventListener('click', () => {
        void logout();
    });

    const user = await initAuth({ requireAuth: true });
    if (!user) return;
    const params = new URLSearchParams(window.location.search);
    isCommunitiesOnlyMode = params.get('step') === 'communities' && user.onboarding_completed !== false;
    if (!isCommunitiesOnlyMode && user.onboarding_completed !== false) {
        window.location.replace(getNextUrl());
        return;
    }

    currentUser = user;
    renderAvatars(user);

    if (isCommunitiesOnlyMode) {
        stepPill1?.classList.add('d-none');
        backBtn?.classList.add('d-none');
        const heroBadge = document.getElementById('welcomeHeroBadge');
        if (heroBadge) {
            heroBadge.innerHTML = '<i class="bi bi-person-check-fill me-1" aria-hidden="true"></i>Hesabın Hazır';
        }
        const heroSubtitle = document.getElementById('welcomeHeroSubtitle');
        if (heroSubtitle) {
            heroSubtitle.textContent = 'İlgi alanlarına uygun toplulukları seçerek ana akışını kişiselleştir.';
        }
        if (params.get('verify') === '1') {
            document.getElementById('welcomeVerifyNotice')?.classList.remove('d-none');
        }
        setStep(2);

        try {
            const list = await apiFetch('/communities?sort=popular&limit=12');
            starterCommunities = Array.isArray(list) ? list : [];
            starterCommunities.forEach((c) => {
                if (c.is_member) selectedCommunities.add(c.name);
            });
        } catch {
            starterCommunities = [];
        }
        renderCommunities();
        return;
    }

    if (usernameInput) {
        usernameInput.value = user.username || '';
    }
    if (bioInput && user.bio) {
        bioInput.value = user.bio;
    }
    updateLivePreview();
    renderSuggestions(user.username);
    void runAvailabilityCheck(usernameInput?.value || '');

    try {
        const list = await apiFetch('/communities?sort=popular&limit=12', { auth: false });
        starterCommunities = Array.isArray(list) ? list : [];
    } catch {
        starterCommunities = [];
    }

    if (starterCommunities.length === 0) {
        stepPill2?.classList.add('d-none');
        if (nextBtn) {
            nextBtn.innerHTML = '<span>Needit\'e Başla</span> <i class="bi bi-check2-circle ms-1" aria-hidden="true"></i>';
        }
    } else {
        renderCommunities();
    }
})();

usernameInput?.addEventListener('input', () => {
    updateLivePreview();
    scheduleAvailabilityCheck(usernameInput.value);
});

bioInput?.addEventListener('input', updateLivePreview);

suggestionsBox?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-suggest-name]');
    if (!chip || !usernameInput) return;
    usernameInput.value = chip.dataset.suggestName;
    updateLivePreview();
    void runAvailabilityCheck(usernameInput.value);
});

document.getElementById('shuffleSuggestionsBtn')?.addEventListener('click', () => {
    renderSuggestions(usernameInput?.value || currentUser?.username || 'needit');
});

document.getElementById('welcomeIdentityForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const chosen = (usernameInput?.value || '').trim();
    const bio = (bioInput?.value || '').trim();
    if (!/^[a-zA-Z0-9_]{3,24}$/.test(chosen)) {
        showWelcomeAlert('Lütfen geçerli bir kullanıcı adı seçin.');
        return;
    }
    if (starterCommunities.length === 0) {
        void submitOnboarding({ username: chosen, bio, skipCommunities: true });
        return;
    }
    setStep(2);
});

quickFinishBtn?.addEventListener('click', () => {
    const fallbackName = currentUser?.username || (usernameInput?.value || '').trim();
    const bio = (bioInput?.value || '').trim();
    if (!fallbackName) return;
    void submitOnboarding({ username: fallbackName, bio, skipCommunities: true });
});

backBtn?.addEventListener('click', () => setStep(1));

commGrid?.addEventListener('click', (e) => {
    const card = e.target.closest('[data-comm-name]');
    if (!card) return;
    const name = card.dataset.commName;
    if (selectedCommunities.has(name)) {
        selectedCommunities.delete(name);
    } else if (selectedCommunities.size < 15) {
        selectedCommunities.add(name);
    }
    renderCommunities();
});

skipCommBtn?.addEventListener('click', () => {
    if (isCommunitiesOnlyMode) {
        window.location.replace(getNextUrl());
        return;
    }
    const chosen = (usernameInput?.value || '').trim();
    const bio = (bioInput?.value || '').trim();
    void submitOnboarding({ username: chosen, bio, skipCommunities: true });
});

finishBtn?.addEventListener('click', async () => {
    if (isCommunitiesOnlyMode) {
        hideWelcomeAlert();
        if (finishBtn) finishBtn.disabled = true;
        if (skipCommBtn) skipCommBtn.disabled = true;
        try {
            await apiFetch('/auth/starter-communities', {
                method: 'POST',
                body: { communities: [...selectedCommunities] }
            });
            window.location.replace(getNextUrl());
        } catch (err) {
            showWelcomeAlert(err.message || 'Topluluklar kaydedilemedi. Lütfen tekrar deneyin.');
            if (finishBtn) finishBtn.disabled = false;
            if (skipCommBtn) skipCommBtn.disabled = false;
        }
        return;
    }
    const chosen = (usernameInput?.value || '').trim();
    const bio = (bioInput?.value || '').trim();
    void submitOnboarding({ username: chosen, bio, skipCommunities: false });
});
