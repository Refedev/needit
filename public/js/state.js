import { apiFetch, getToken, clearSession } from './api.js';
import { unsubscribeFromPush } from './push.js';

let currentUser = null;
let authPromise = null;
const listeners = new Set();

function hydrateCachedUser() {
    if (!getToken()) return null;
    try {
        const raw = localStorage.getItem('user');
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && parsed.id && parsed.username) {
            return parsed;
        }
    } catch {
        // ignore corrupted cache
    }
    return null;
}

currentUser = hydrateCachedUser();

export function getCurrentUser() {
    return currentUser;
}

export function onUserChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

function notify() {
    listeners.forEach((fn) => {
        try {
            fn(currentUser);
        } catch (err) {
            console.error(err);
        }
    });
}

export async function refreshCurrentUser() {
    if (!getToken()) {
        currentUser = null;
        notify();
        return null;
    }

    try {
        currentUser = await apiFetch('/auth/me');
        localStorage.setItem('user', JSON.stringify({
            id: currentUser.id,
            username: currentUser.username,
            email: currentUser.email || null,
            email_verified: Boolean(currentUser.email_verified),
            has_password: currentUser.has_password !== false,
            google_linked: Boolean(currentUser.google_linked),
            onboarding_completed: currentUser.onboarding_completed !== false,
            karma: currentUser.karma,
            coins: currentUser.coins,
            avatar_url: currentUser.avatar_url,
            streak_current: Number(currentUser.streak_current ?? currentUser.streak?.current ?? 0),
            streak_longest: Number(currentUser.streak_longest ?? currentUser.streak?.longest ?? 0),
            streak_active_today: Boolean(currentUser.streak_active_today ?? currentUser.streak?.active_today ?? false)
        }));
    } catch {
        currentUser = null;
        clearSession();
    }
    notify();
    return currentUser;
}

export function initAuth({ requireAuth = false } = {}) {
    if (!authPromise) {
        authPromise = refreshCurrentUser();
    }
    return authPromise.then((user) => {
        if (requireAuth && !user) {
            const next = encodeURIComponent(window.location.pathname + window.location.search);
            window.location.href = `/login?next=${next}`;
            return null;
        }
        if (user && user.onboarding_completed === false) {
            const p = window.location.pathname.toLowerCase();
            if (p !== '/welcome' && p !== '/welcome.html' && p !== '/login' && p !== '/login.html') {
                const next = encodeURIComponent(window.location.pathname + window.location.search);
                window.location.replace(`/welcome?next=${next}`);
                return null;
            }
        }
        return user;
    });
}

export function requireAuthOrRedirect() {
    if (currentUser) return true;
    const next = encodeURIComponent(window.location.pathname + window.location.search);
    window.location.href = `/login?next=${next}`;
    return false;
}

export async function logout() {
    await unsubscribeFromPush({ silent: true }).catch(() => {});
    try {
        await apiFetch('/auth/logout', { method: 'POST', auth: false });
    } catch {
        // ignore network failures during logout
    }
    clearSession();
    currentUser = null;
    notify();
    window.location.href = '/login';
}
