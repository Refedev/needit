import { apiFetch, getToken } from '../api.js';
import { toggleTheme, syncThemeIcons } from '../theme.js';

const loginForm = document.getElementById('loginForm');
const registerForm = document.getElementById('registerForm');
const forgotForm = document.getElementById('forgotForm');
const resetForm = document.getElementById('resetForm');
const authAlert = document.getElementById('authAlert');
const authTabs = document.getElementById('authTabs');
const authTabsContent = document.getElementById('authTabsContent');
const forgotPanel = document.getElementById('forgotPanel');
const resetPanel = document.getElementById('resetPanel');
const verifyPanel = document.getElementById('verifyPanel');
const googleAuthBlock = document.getElementById('googleAuthBlock');
const googleLoginBtn = document.getElementById('googleLoginBtn');
const googleLoginLabel = document.getElementById('googleLoginLabel');
const googleAuthNote = document.getElementById('googleAuthNote');

let googleBlockEnabled = false;
let currentPanelMode = 'tabs';

const OAUTH_ERROR_MESSAGES = {
    cancelled: 'Google ile giriş iptal edildi.',
    invalid_state: 'Güvenlik doğrulaması başarısız oldu. Lütfen tekrar deneyin.',
    not_configured: 'Google ile giriş henüz sunucuda yapılandırılmamış.',
    unverified_account: 'Bu e-posta adresine kayıtlı doğrulanmamış bir hesap var. Güvenliğiniz için önce mevcut şifrenizle giriş yapıp e-postanızı doğrulayın.',
    unverified_google_email: 'Google hesabınızın e-posta adresi doğrulanmamış olduğu için giriş yapılamadı.',
    account_conflict: 'Bu e-posta adresi farklı bir Google hesabıyla zaten eşleştirilmiş.',
    failed: 'Google ile giriş sırasında bir hata oluştu. Lütfen tekrar deneyin.'
};

function showAuthAlert(message, type = 'danger') {
    if (!authAlert) return;
    authAlert.className = `alert alert-${type} mt-3`;
    authAlert.textContent = message;
    authAlert.classList.remove('d-none');
}

function hideAuthAlert() {
    authAlert?.classList.add('d-none');
}

function showPanel(mode) {
    currentPanelMode = mode;
    hideAuthAlert();
    const isTabs = mode === 'tabs';
    authTabs?.classList.toggle('d-none', !isTabs);
    authTabsContent?.classList.toggle('d-none', !isTabs);
    googleAuthBlock?.classList.toggle('d-none', !isTabs || !googleBlockEnabled);
    forgotPanel?.classList.toggle('d-none', mode !== 'forgot');
    resetPanel?.classList.toggle('d-none', mode !== 'reset');
    verifyPanel?.classList.toggle('d-none', mode !== 'verify');
}

async function initGoogleProviderButton() {
    if (!googleAuthBlock || !googleLoginBtn) return;
    try {
        const providers = await apiFetch('/auth/providers', { auth: false, cache: 'no-store' });
        if (providers?.google) {
            googleBlockEnabled = true;
            const next = getNextUrl();
            googleLoginBtn.href = next && next !== '/'
                ? `/api/auth/google?next=${encodeURIComponent(next)}`
                : '/api/auth/google';
            googleLoginBtn.classList.remove('disabled');
            googleLoginBtn.removeAttribute('aria-disabled');
            googleLoginBtn.removeAttribute('tabindex');
            delete googleLoginBtn.dataset.disabled;
            if (googleLoginLabel) googleLoginLabel.textContent = 'Google ile Devam Et';
            googleAuthNote?.classList.add('d-none');
        } else if (providers?.isDev) {
            googleBlockEnabled = true;
            googleLoginBtn.href = '#';
            googleLoginBtn.classList.add('disabled');
            googleLoginBtn.setAttribute('aria-disabled', 'true');
            googleLoginBtn.setAttribute('tabindex', '-1');
            googleLoginBtn.dataset.disabled = 'true';
            if (googleLoginLabel) googleLoginLabel.textContent = 'Google ile Devam Et';
            if (googleAuthNote) {
                googleAuthNote.textContent = 'API anahtarı bekleniyor';
                googleAuthNote.classList.remove('d-none');
            }
        } else {
            googleBlockEnabled = false;
        }
    } catch (err) {
        console.warn('[auth] /api/auth/providers yüklenemedi:', err);
        googleBlockEnabled = false;
    }
    googleAuthBlock.classList.toggle('d-none', currentPanelMode !== 'tabs' || !googleBlockEnabled);
}

googleLoginBtn?.addEventListener('click', (e) => {
    if (googleLoginBtn.dataset.disabled === 'true') {
        e.preventDefault();
    }
});

function getNextUrl() {
    const params = new URLSearchParams(window.location.search);
    const next = params.get('next');
    if (next && next.startsWith('/') && !next.startsWith('//')) {
        return next;
    }
    return '/';
}

async function handleVerifyEmailFlow(token) {
    showPanel('verify');
    const iconWrap = document.getElementById('verifyIconWrap');
    const titleEl = document.getElementById('verifyStatusTitle');
    const msgEl = document.getElementById('verifyStatusMsg');
    const linkEl = document.getElementById('verifyActionLink');

    if (!token) {
        if (iconWrap) iconWrap.innerHTML = '<i class="bi bi-x-circle-fill text-danger" aria-hidden="true"></i>';
        if (titleEl) titleEl.textContent = 'Doğrulama Bağlantısı Eksik';
        if (msgEl) msgEl.textContent = 'Geçerli bir doğrulama anahtarı bulunamadı.';
        if (linkEl) {
            linkEl.textContent = 'Giriş Sayfasına Dön';
            linkEl.href = '/login';
            linkEl.classList.remove('d-none');
        }
        return;
    }

    try {
        const res = await apiFetch('/auth/verify-email', {
            method: 'POST',
            auth: false,
            body: { token }
        });
        sessionStorage.removeItem('needit_verify_banner_dismissed');
        if (iconWrap) iconWrap.innerHTML = '<i class="bi bi-patch-check-fill text-success" aria-hidden="true"></i>';
        if (titleEl) titleEl.textContent = 'E-posta Doğrulandı';
        if (msgEl) msgEl.textContent = res.message || 'E-posta adresiniz başarıyla doğrulandı.';
        if (linkEl) {
            linkEl.textContent = getToken() ? 'Ana Akışa Devam Et' : 'Giriş Yap';
            linkEl.href = getToken() ? '/' : '/login';
            linkEl.classList.remove('d-none');
        }
    } catch (err) {
        if (iconWrap) iconWrap.innerHTML = '<i class="bi bi-x-circle-fill text-danger" aria-hidden="true"></i>';
        if (titleEl) titleEl.textContent = 'Doğrulama Başarısız';
        if (msgEl) msgEl.textContent = err.message || 'Doğrulama bağlantısı geçersiz veya süresi dolmuş.';
        if (linkEl) {
            linkEl.textContent = 'Giriş Sayfasına Dön';
            linkEl.href = '/login';
            linkEl.classList.remove('d-none');
        }
    }
}

(async () => {
    syncThemeIcons();
    document.getElementById('themeToggleBtn')?.addEventListener('click', toggleTheme);

    document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const input = document.getElementById(btn.dataset.togglePassword);
            if (!input) return;
            const show = input.type === 'password';
            input.type = show ? 'text' : 'password';
            const icon = btn.querySelector('i');
            if (icon) icon.className = show ? 'bi bi-eye-slash' : 'bi bi-eye';
        });
    });

    const params = new URLSearchParams(window.location.search);
    const pathname = window.location.pathname.toLowerCase();

    if (pathname === '/verify-email') {
        await handleVerifyEmailFlow(params.get('token'));
        return;
    }

    if (pathname === '/reset-password') {
        const token = params.get('token');
        showPanel('reset');
        if (!token) {
            showAuthAlert('Geçerli bir şifre sıfırlama bağlantısı bulunamadı.');
        }
        return;
    }

    if (params.get('oauth') === 'success') {
        try {
            const data = await apiFetch('/auth/refresh', { method: 'POST', auth: false });
            if (data && data.token && data.user) {
                localStorage.setItem('token', data.token);
                localStorage.setItem('user', JSON.stringify(data.user));
                const next = getNextUrl();
                if (data.user.onboarding_completed === false) {
                    window.location.replace(
                        next && next !== '/' ? `/welcome?next=${encodeURIComponent(next)}` : '/welcome'
                    );
                    return;
                }
                window.location.replace(next);
                return;
            }
        } catch {
            // fallback to error message below
        }
        window.history.replaceState({}, '', '/login');
        showAuthAlert('Google oturumu başlatılamadı. Lütfen tekrar deneyin.');
        void initGoogleProviderButton();
        return;
    }

    const oauthError = params.get('oauth_error');
    if (oauthError) {
        const cleanParams = new URLSearchParams(window.location.search);
        cleanParams.delete('oauth_error');
        const cleanQuery = cleanParams.toString();
        window.history.replaceState({}, '', cleanQuery ? `/login?${cleanQuery}` : '/login');
        showAuthAlert(OAUTH_ERROR_MESSAGES[oauthError] || OAUTH_ERROR_MESSAGES.failed);
        void initGoogleProviderButton();
        return;
    }

    if (getToken()) {
        try {
            const me = await apiFetch('/auth/me');
            const next = getNextUrl();
            if (me && me.onboarding_completed === false) {
                window.location.href = next && next !== '/' ? `/welcome?next=${encodeURIComponent(next)}` : '/welcome';
                return;
            }
            window.location.href = next;
            return;
        } catch {
            localStorage.removeItem('token');
            localStorage.removeItem('user');
        }
    }

    if (params.get('tab') === 'register') {
        document.getElementById('register-tab')?.click();
    } else if (params.get('tab') === 'forgot') {
        showPanel('forgot');
    }
    void initGoogleProviderButton();
})();

document.getElementById('showForgotBtn')?.addEventListener('click', () => showPanel('forgot'));
document.getElementById('backToLoginFromForgot')?.addEventListener('click', () => showPanel('tabs'));

loginForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = document.getElementById('loginUsername').value.trim();
    const password = document.getElementById('loginPassword').value;

    try {
        const data = await apiFetch('/auth/login', {
            method: 'POST',
            auth: false,
            body: { username, password }
        });
        localStorage.setItem('token', data.token);
        localStorage.setItem('user', JSON.stringify(data.user));
        const next = getNextUrl();
        if (data.user?.onboarding_completed === false) {
            window.location.href = next && next !== '/' ? `/welcome?next=${encodeURIComponent(next)}` : '/welcome';
            return;
        }
        window.location.href = next;
    } catch (err) {
        showAuthAlert(err.message || 'Giriş yapılamadı.');
    }
});

registerForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = document.getElementById('regUsername').value.trim();
    const email = document.getElementById('regEmail')?.value.trim();
    const password = document.getElementById('regPassword').value;

    try {
        const res = await apiFetch('/auth/register', {
            method: 'POST',
            auth: false,
            body: { username, email, password }
        });
        try {
            const loginData = await apiFetch('/auth/login', {
                method: 'POST',
                auth: false,
                body: { username, password }
            });
            if (loginData?.token && loginData?.user) {
                localStorage.setItem('token', loginData.token);
                localStorage.setItem('user', JSON.stringify(loginData.user));
                const next = getNextUrl();
                const params = new URLSearchParams({ step: 'communities' });
                if (res.verificationSent) params.set('verify', '1');
                if (next && next !== '/') params.set('next', next);
                window.location.href = `/welcome?${params.toString()}`;
                return;
            }
        } catch {
            // fallback to manual login prompt below
        }
        const note = res.verificationSent
            ? 'Kayıt başarılı! E-posta kutunuza gelen doğrulama bağlantısına tıklayabilir ve hemen giriş yapabilirsiniz.'
            : 'Kayıt başarılı! Şimdi giriş yapabilirsiniz.';
        showAuthAlert(note, 'success');
        document.getElementById('loginUsername').value = username;
        document.getElementById('login-tab')?.click();
    } catch (err) {
        showAuthAlert(err.message || 'Kayıt başarısız.');
    }
});

forgotForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('forgotEmail').value.trim();
    const btn = forgotForm.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
        const res = await apiFetch('/auth/forgot-password', {
            method: 'POST',
            auth: false,
            body: { email }
        });
        showAuthAlert(res.message || 'Sıfırlama bağlantısı e-posta adresinize gönderildi.', 'success');
    } catch (err) {
        showAuthAlert(err.message || 'Talep gönderilemedi.');
    } finally {
        if (btn) btn.disabled = false;
    }
});

resetForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const params = new URLSearchParams(window.location.search);
    const token = params.get('token');
    const newPassword = document.getElementById('resetNewPassword').value;
    const confirmPassword = document.getElementById('resetConfirmPassword').value;

    if (!token) {
        showAuthAlert('Sıfırlama anahtarı eksik.');
        return;
    }
    if (newPassword !== confirmPassword) {
        showAuthAlert('Girilen şifreler birbiriyle eşleşmiyor.');
        return;
    }

    const btn = resetForm.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
        const res = await apiFetch('/auth/reset-password', {
            method: 'POST',
            auth: false,
            body: { token, newPassword }
        });
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        showPanel('tabs');
        void initGoogleProviderButton();
        showAuthAlert(res.message || 'Şifreniz güncellendi. Yeni şifrenizle giriş yapabilirsiniz.', 'success');
        document.getElementById('login-tab')?.click();
    } catch (err) {
        showAuthAlert(err.message || 'Şifre sıfırlanamadı.');
    } finally {
        if (btn) btn.disabled = false;
    }
});
