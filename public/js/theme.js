export function getTheme() {
    return document.documentElement.getAttribute('data-bs-theme') || 'light';
}

export function setTheme(theme) {
    const normalized = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-bs-theme', normalized);
    localStorage.setItem('needit_theme', normalized);
    syncThemeIcons();
}

export function toggleTheme() {
    setTheme(getTheme() === 'dark' ? 'light' : 'dark');
}

export function syncThemeIcons() {
    const isDark = getTheme() === 'dark';
    document.querySelectorAll('[data-theme-icon]').forEach((el) => {
        el.className = isDark ? 'bi bi-sun-fill' : 'bi bi-moon-stars-fill';
    });
}
