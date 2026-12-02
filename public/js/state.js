import { apiFetch, getToken, clearSession } from './api.js';

let currentUser = null;
let authPromise = null;
const listeners = new Set();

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
            karma: currentUser.karma,
            avatar_url: currentUser.avatar_url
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
            window.location.href = `login.html?next=${next}`;
            return null;
        }
        return user;
    });
}

export function requireAuthOrRedirect() {
    if (currentUser) return true;
    const next = encodeURIComponent(window.location.pathname + window.location.search);
    window.location.href = `login.html?next=${next}`;
    return false;
}

export function logout() {
    clearSession();
    currentUser = null;
    notify();
    window.location.href = 'login.html';
}
