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
    hideAuthAlert();
    const isTabs = mode === 'tabs';
    authTabs?.classList.toggle('d-none', !isTabs);
    authTabsContent?.classList.toggle('d-none', !isTabs);
    forgotPanel?.classList.toggle('d-none', mode !== 'forgot');
    resetPanel?.classList.toggle('d-none', mode !== 'reset');
    verifyPanel?.classList.toggle('d-none', mode !== 'verify');
}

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

    if (getToken()) {
        try {
            await apiFetch('/auth/me');
            window.location.href = getNextUrl();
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
        window.location.href = getNextUrl();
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
        showAuthAlert(res.message || 'Şifreniz güncellendi. Yeni şifrenizle giriş yapabilirsiniz.', 'success');
        document.getElementById('login-tab')?.click();
    } catch (err) {
        showAuthAlert(err.message || 'Şifre sıfırlanamadı.');
    } finally {
        if (btn) btn.disabled = false;
    }
});
