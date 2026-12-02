import { apiFetch, getToken } from '../api.js';
import { toggleTheme, syncThemeIcons } from '../theme.js';

const loginForm = document.getElementById('loginForm');
const registerForm = document.getElementById('registerForm');
const authAlert = document.getElementById('authAlert');

function showAuthAlert(message, type = 'danger') {
    authAlert.className = `alert alert-${type} mt-3`;
    authAlert.textContent = message;
    authAlert.classList.remove('d-none');
}

function getNextUrl() {
    const params = new URLSearchParams(window.location.search);
    const next = params.get('next');
    if (next && next.startsWith('/') && !next.startsWith('//')) {
        return next;
    }
    return 'index.html';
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

    const params = new URLSearchParams(window.location.search);
    if (params.get('tab') === 'register') {
        document.getElementById('register-tab')?.click();
    }
})();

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
    const password = document.getElementById('regPassword').value;

    try {
        await apiFetch('/auth/register', {
            method: 'POST',
            auth: false,
            body: { username, password }
        });
        showAuthAlert('Kayıt başarılı! Şimdi giriş yapabilirsiniz.', 'success');
        document.getElementById('loginUsername').value = username;
        document.getElementById('login-tab')?.click();
    } catch (err) {
        showAuthAlert(err.message || 'Kayıt başarısız.');
    }
});
