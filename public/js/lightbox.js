import { escapeHtml, safeUrl } from './sanitize.js';

let currentItems = [];
let currentIndex = 0;

function ensureLightboxModal() {
    let el = document.getElementById('needitLightboxModal');
    if (el) return el;

    document.body.insertAdjacentHTML('beforeend', `
    <div id="needitLightboxModal" class="lightbox-backdrop d-none" role="dialog" aria-modal="true" aria-label="Görsel Önizleme">
        <div class="lightbox-topbar">
            <span id="needitLightboxCounter" class="lightbox-counter">1 / 1</span>
            <div class="d-flex align-items-center gap-2">
                <a id="needitLightboxExternal" href="#" target="_blank" rel="noopener noreferrer" class="lightbox-ctrl-btn" title="Yeni sekmede aç" aria-label="Yeni sekmede aç">
                    <i class="bi bi-box-arrow-up-right" aria-hidden="true"></i>
                </a>
                <button type="button" id="needitLightboxZoomBtn" class="lightbox-ctrl-btn" title="Yakınlaştır / Uzaklaştır" aria-label="Yakınlaştır">
                    <i class="bi bi-zoom-in" aria-hidden="true"></i>
                </button>
                <button type="button" id="needitLightboxCloseBtn" class="lightbox-ctrl-btn" title="Kapat (Esc)" aria-label="Kapat">
                    <i class="bi bi-x-lg" aria-hidden="true"></i>
                </button>
            </div>
        </div>
        <button type="button" id="needitLightboxPrevBtn" class="lightbox-nav-btn lightbox-nav-prev" aria-label="Önceki Görsel">
            <i class="bi bi-chevron-left" aria-hidden="true"></i>
        </button>
        <div class="lightbox-stage" id="needitLightboxStage">
            <img id="needitLightboxImg" class="lightbox-img" src="" alt="Görsel önizleme">
        </div>
        <button type="button" id="needitLightboxNextBtn" class="lightbox-nav-btn lightbox-nav-next" aria-label="Sonraki Görsel">
            <i class="bi bi-chevron-right" aria-hidden="true"></i>
        </button>
    </div>`);

    el = document.getElementById('needitLightboxModal');
    const img = document.getElementById('needitLightboxImg');
    const zoomBtn = document.getElementById('needitLightboxZoomBtn');

    const toggleZoom = () => {
        const zoomed = img.classList.toggle('is-zoomed');
        const icon = zoomBtn?.querySelector('i');
        if (icon) icon.className = zoomed ? 'bi bi-zoom-out' : 'bi bi-zoom-in';
    };

    const close = () => {
        el.classList.add('d-none');
        document.body.style.overflow = '';
        img.classList.remove('is-zoomed');
        img.src = '';
    };

    const step = (delta) => {
        if (currentItems.length <= 1) return;
        currentIndex = (currentIndex + delta + currentItems.length) % currentItems.length;
        renderCurrentSlide();
    };

    document.getElementById('needitLightboxCloseBtn')?.addEventListener('click', close);
    document.getElementById('needitLightboxPrevBtn')?.addEventListener('click', () => step(-1));
    document.getElementById('needitLightboxNextBtn')?.addEventListener('click', () => step(1));
    zoomBtn?.addEventListener('click', toggleZoom);
    img?.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleZoom();
    });
    document.getElementById('needitLightboxStage')?.addEventListener('click', (e) => {
        if (e.target.id === 'needitLightboxStage') close();
    });
    el.addEventListener('click', (e) => {
        if (e.target === el) close();
    });

    document.addEventListener('keydown', (e) => {
        if (el.classList.contains('d-none')) return;
        if (e.key === 'Escape') {
            e.preventDefault();
            close();
        } else if (e.key === 'ArrowLeft') {
            e.preventDefault();
            step(-1);
        } else if (e.key === 'ArrowRight') {
            e.preventDefault();
            step(1);
        }
    });

    return el;
}

function renderCurrentSlide() {
    const item = currentItems[currentIndex];
    if (!item) return;

    const img = document.getElementById('needitLightboxImg');
    const counter = document.getElementById('needitLightboxCounter');
    const ext = document.getElementById('needitLightboxExternal');
    const prevBtn = document.getElementById('needitLightboxPrevBtn');
    const nextBtn = document.getElementById('needitLightboxNextBtn');
    const zoomBtn = document.getElementById('needitLightboxZoomBtn');

    img.classList.remove('is-zoomed');
    const icon = zoomBtn?.querySelector('i');
    if (icon) icon.className = 'bi bi-zoom-in';

    img.src = item.url;
    img.alt = item.alt || 'Görsel önizleme';
    if (ext) ext.href = item.url;
    if (counter) counter.textContent = `${currentIndex + 1} / ${currentItems.length}`;
    const multi = currentItems.length > 1;
    prevBtn?.classList.toggle('d-none', !multi);
    nextBtn?.classList.toggle('d-none', !multi);
}

export function openLightbox(items, startIndex = 0) {
    const cleanItems = (items || [])
        .map((it) => ({
            url: safeUrl(it.url),
            alt: typeof it.alt === 'string' ? it.alt : 'Görsel önizleme'
        }))
        .filter((it) => Boolean(it.url));

    if (!cleanItems.length) return;
    const modal = ensureLightboxModal();
    currentItems = cleanItems;
    currentIndex = Math.max(0, Math.min(cleanItems.length - 1, Number(startIndex) || 0));
    renderCurrentSlide();
    modal.classList.remove('d-none');
    document.body.style.overflow = 'hidden';
}

export function bindLightboxDelegation(container) {
    if (!container || container.dataset.lightboxBound) return;
    container.dataset.lightboxBound = '1';

    container.addEventListener('click', (e) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
        const trigger = e.target.closest('a[data-lightbox-group]');
        if (!trigger) return;

        e.preventDefault();
        e.stopPropagation();

        const group = trigger.dataset.lightboxGroup;
        const scope = trigger.closest('.post-card, .comment-item') || container;
        const groupLinks = Array.from(scope.querySelectorAll('a[data-lightbox-group]'))
            .filter((el) => el.dataset.lightboxGroup === group);

        const items = groupLinks.map((el) => ({
            url: el.dataset.lightboxSrc || el.getAttribute('href') || '',
            alt: el.querySelector('img')?.getAttribute('alt') || 'Görsel önizleme'
        }));
        const idx = Math.max(0, groupLinks.indexOf(trigger));
        openLightbox(items, idx);
    });
}

export function escapeLightboxAttr(url) {
    return escapeHtml(safeUrl(url));
}
