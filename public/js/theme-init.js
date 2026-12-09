(() => {
    const saved = localStorage.getItem('needit_theme');
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const theme = saved === 'dark' || saved === 'light' ? saved : (prefersDark ? 'dark' : 'light');
    document.documentElement.setAttribute('data-bs-theme', theme);

    const themeColor = theme === 'dark' ? '#0b0d14' : '#f5f3ef';
    document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
        meta.setAttribute('content', themeColor);
    });

    const density = localStorage.getItem('needit_density');
    const validDensity = density === 'compact' || density === 'comfortable' ? density : 'normal';
    document.documentElement.setAttribute('data-density', validDensity);
})();
