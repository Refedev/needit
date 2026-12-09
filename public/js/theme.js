const THEME_KEY = 'needit_theme';
const DENSITY_KEY = 'needit_density';
const NSFW_KEY = 'needit_nsfw_mode';

let mediaListenerBound = false;

function resolveTheme(pref) {
    if (pref === 'dark' || pref === 'light') return pref;
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    return prefersDark ? 'dark' : 'light';
}

function syncMetaThemeColor(resolvedTheme) {
    const color = resolvedTheme === 'dark' ? '#0b0d14' : '#f5f3ef';
    document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
        meta.setAttribute('content', color);
    });
}

function dispatchThemeChange(preference, theme) {
    window.dispatchEvent(new CustomEvent('needit:themechange', {
        detail: { preference, theme }
    }));
}

function bindSystemMediaWatcher() {
    if (mediaListenerBound || !window.matchMedia) return;
    mediaListenerBound = true;
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => {
        if (getThemePreference() === 'system') {
            const next = resolveTheme('system');
            document.documentElement.setAttribute('data-bs-theme', next);
            syncMetaThemeColor(next);
            syncThemeIcons();
            dispatchThemeChange('system', next);
        }
    };
    if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', onChange);
    } else if (typeof mql.addListener === 'function') {
        mql.addListener(onChange);
    }
}

bindSystemMediaWatcher();

export function getThemePreference() {
    const raw = localStorage.getItem(THEME_KEY);
    return raw === 'dark' || raw === 'light' || raw === 'system' ? raw : 'system';
}

export function getTheme() {
    bindSystemMediaWatcher();
    return document.documentElement.getAttribute('data-bs-theme') || resolveTheme(getThemePreference());
}

export function setTheme(pref) {
    const normalized = pref === 'dark' || pref === 'light' || pref === 'system' ? pref : 'system';
    localStorage.setItem(THEME_KEY, normalized);
    const resolved = resolveTheme(normalized);
    document.documentElement.setAttribute('data-bs-theme', resolved);
    syncMetaThemeColor(resolved);
    bindSystemMediaWatcher();
    syncThemeIcons();
    dispatchThemeChange(normalized, resolved);
    return resolved;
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

export function getDensity() {
    const raw = localStorage.getItem(DENSITY_KEY);
    return raw === 'compact' || raw === 'comfortable' ? raw : 'normal';
}

export function setDensity(density) {
    const normalized = density === 'compact' || density === 'comfortable' ? density : 'normal';
    localStorage.setItem(DENSITY_KEY, normalized);
    document.documentElement.setAttribute('data-density', normalized);
}

export function getNsfwMode() {
    const raw = localStorage.getItem(NSFW_KEY);
    return raw === 'hide' || raw === 'show' ? raw : 'blur';
}

export function setNsfwMode(mode) {
    const normalized = mode === 'hide' || mode === 'show' ? mode : 'blur';
    localStorage.setItem(NSFW_KEY, normalized);
}
