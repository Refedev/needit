import { postUrl } from './routes.js';

let selectedIndex = -1;
let initialized = false;

function ensureShortcutsModal() {
    if (document.getElementById('shortcutsHelpModal')) return;
    document.body.insertAdjacentHTML('beforeend', `
    <div class="modal fade" id="shortcutsHelpModal" tabindex="-1" aria-hidden="true">
      <div class="modal-dialog modal-dialog-centered">
        <div class="modal-content rounded-4 shadow">
          <div class="modal-header border-bottom-0">
            <h5 class="modal-title fw-bold"><i class="bi bi-keyboard text-primary me-2"></i>Klavye Kısayolları</h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Kapat"></button>
          </div>
          <div class="modal-body pt-0">
            <div class="list-group list-group-flush small">
              <div class="list-group-item d-flex justify-content-between"><span>Sonraki / Önceki Gönderi</span><span><kbd>J</kbd> / <kbd>K</kbd></span></div>
              <div class="list-group-item d-flex justify-content-between"><span>Yukarı / Aşağı Oy Ver</span><span><kbd>A</kbd> / <kbd>Z</kbd></span></div>
              <div class="list-group-item d-flex justify-content-between"><span>Gönderiyi Kaydet</span><span><kbd>S</kbd></span></div>
              <div class="list-group-item d-flex justify-content-between"><span>Gönderiyi Aç</span><span><kbd>Enter</kbd> / <kbd>O</kbd></span></div>
              <div class="list-group-item d-flex justify-content-between"><span>Yeni Gönderi Oluştur</span><span><kbd>C</kbd></span></div>
              <div class="list-group-item d-flex justify-content-between"><span>Arama Kutusuna Odaklan</span><span><kbd>/</kbd></span></div>
              <div class="list-group-item d-flex justify-content-between"><span>Bu Yardımı Göster</span><span><kbd>?</kbd></span></div>
            </div>
          </div>
        </div>
      </div>
    </div>`);
}

function getCards(container) {
    return Array.from(container.querySelectorAll('.post-card[data-post-id]'));
}

function selectCard(container, nextIdx) {
    const cards = getCards(container);
    if (!cards.length) return null;

    const clamped = Math.max(0, Math.min(cards.length - 1, nextIdx));
    cards.forEach((c) => c.classList.remove('kbd-selected'));
    selectedIndex = clamped;
    const card = cards[clamped];
    card.classList.add('kbd-selected');
    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    return card;
}

export function resetShortcutSelection() {
    selectedIndex = -1;
    document.querySelectorAll('.post-card.kbd-selected').forEach((el) => {
        el.classList.remove('kbd-selected');
    });
}

export function initShortcuts({ containerId = 'postsContainer' } = {}) {
    if (initialized) return;
    initialized = true;

    document.addEventListener('keydown', (e) => {
        const active = document.activeElement;
        if (
            active &&
            (active.tagName === 'INPUT' ||
                active.tagName === 'TEXTAREA' ||
                active.tagName === 'SELECT' ||
                active.isContentEditable)
        ) {
            return;
        }
        if (e.ctrlKey || e.metaKey || e.altKey) return;

        if (e.key === '?') {
            e.preventDefault();
            ensureShortcutsModal();
            window.bootstrap?.Modal.getOrCreateInstance(document.getElementById('shortcutsHelpModal')).show();
            return;
        }

        if (e.key.toLowerCase() === 'c') {
            window.location.href = '/submit';
            return;
        }

        const container = document.getElementById(containerId);
        if (!container) return;

        const key = e.key.toLowerCase();
        if (key === 'j') {
            e.preventDefault();
            selectCard(container, selectedIndex + 1);
        } else if (key === 'k') {
            e.preventDefault();
            selectCard(container, selectedIndex <= 0 ? 0 : selectedIndex - 1);
        } else if (key === 'a' || key === 'z' || key === 's' || key === 'o' || e.key === 'Enter') {
            const cards = getCards(container);
            const card = cards[selectedIndex];
            if (!card) return;
            e.preventDefault();
            if (key === 'a') card.querySelector('.vote-btn.upvote')?.click();
            else if (key === 'z') card.querySelector('.vote-btn.downvote')?.click();
            else if (key === 's') card.querySelector('[data-action="save"]')?.click();
            else {
                const link = card.querySelector('.post-title-link a');
                if (link) window.location.href = link.getAttribute('href');
                else window.location.href = postUrl({ id: card.dataset.postId });
            }
        }
    });
}
