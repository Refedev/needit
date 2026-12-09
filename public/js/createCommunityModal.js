import { apiFetch } from './api.js';
import { requireAuthOrRedirect } from './state.js';
import { escapeHtml } from './sanitize.js';
import { showToast } from './toast.js';
import { communityUrl } from './routes.js';

const PRESET_COLORS = ['#4a76a8', '#3b76f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899'];

let slugManuallyEdited = false;
let checkSeq = 0;
let checkTimer = null;
let slugState = { value: '', available: false, pending: false };
let activeOnCreated = null;

export function slugifyCommunityName(raw) {
    const trMap = {
        'ğ': 'g', 'Ğ': 'g',
        'ü': 'u', 'Ü': 'u',
        'ş': 's', 'Ş': 's',
        'ı': 'i', 'İ': 'i',
        'ö': 'o', 'Ö': 'o',
        'ç': 'c', 'Ç': 'c'
    };
    const mapped = String(raw || '').replace(/[ğĞüÜşŞıİöÖçÇ]/g, (ch) => trMap[ch] || ch);
    return mapped
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 24);
}

function updatePreview() {
    const name = (document.getElementById('globalCommName')?.value || '').trim() || 'ornek_topluluk';
    const title = (document.getElementById('globalCommDisplayName')?.value || '').trim() || 'Örnek Topluluk';
    const desc = (document.getElementById('globalCommDescription')?.value || '').trim() || 'Topluluk açıklaması burada görünür.';
    const color = document.getElementById('globalCommColor')?.value || '#4a76a8';

    const dot = document.getElementById('globalCommPreviewAvatar');
    const slugEl = document.getElementById('globalCommPreviewSlug');
    const titleEl = document.getElementById('globalCommPreviewTitle');
    const descEl = document.getElementById('globalCommPreviewDesc');

    if (dot) {
        dot.style.backgroundColor = color;
        dot.textContent = name.charAt(0).toUpperCase();
    }
    if (slugEl) slugEl.textContent = `n/${name}`;
    if (titleEl) titleEl.textContent = title;
    if (descEl) descEl.textContent = desc;
}

function setSlugStatus(html, tone) {
    const el = document.getElementById('globalCommSlugStatus');
    if (!el) return;
    el.className = `small mt-1 ${tone}`;
    el.innerHTML = html;
}

function syncSubmitButton() {
    const btn = document.getElementById('globalCommSubmitBtn');
    if (!btn) return;
    const raw = (document.getElementById('globalCommName')?.value || '').trim();
    const ok = /^[a-z0-9_]{3,24}$/.test(raw) && !slugState.pending && slugState.available;
    btn.disabled = !ok;
}

async function runAvailabilityCheck(name) {
    const seq = ++checkSeq;
    const clean = name.trim().toLowerCase();

    if (clean.length < 3) {
        slugState = { value: clean, available: false, pending: false };
        setSlugStatus('En az 3 karakter olmalıdır.', 'text-muted');
        syncSubmitButton();
        return;
    }
    if (!/^[a-z0-9_]{3,24}$/.test(clean)) {
        slugState = { value: clean, available: false, pending: false };
        setSlugStatus('<i class="bi bi-exclamation-circle me-1" aria-hidden="true"></i>Yalnızca küçük harf, rakam ve alt çizgi (_).', 'text-danger');
        syncSubmitButton();
        return;
    }

    slugState = { value: clean, available: false, pending: true };
    setSlugStatus('<i class="bi bi-hourglass-split me-1" aria-hidden="true"></i>Kontrol ediliyor...', 'text-muted');
    syncSubmitButton();

    try {
        const res = await apiFetch(`/communities/available?name=${encodeURIComponent(clean)}`, { auth: false });
        if (seq !== checkSeq) return;
        slugState = { value: clean, available: Boolean(res.available), pending: false };
        if (res.available) {
            setSlugStatus('<i class="bi bi-check-circle-fill me-1" aria-hidden="true"></i>Bu topluluk kısa adı müsait!', 'text-success');
        } else {
            setSlugStatus(`<i class="bi bi-x-circle-fill me-1" aria-hidden="true"></i>${escapeHtml(res.reason || 'Kullanılamaz.')}`, 'text-danger');
        }
    } catch {
        if (seq !== checkSeq) return;
        slugState = { value: clean, available: true, pending: false };
        setSlugStatus('Yalnızca küçük harf, rakam ve alt çizgi (_).', 'text-muted');
    }
    syncSubmitButton();
}

function scheduleCheck(val) {
    clearTimeout(checkTimer);
    checkTimer = setTimeout(() => {
        void runAvailabilityCheck(val);
    }, 220);
}

function syncSwatches(color) {
    document.querySelectorAll('[data-comm-swatch]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.commSwatch.toLowerCase() === String(color).toLowerCase());
    });
}

function ensureModal() {
    if (document.getElementById('globalCreateCommunityModal')) return;

    const swatchesHtml = PRESET_COLORS.map((hex) => `
        <button type="button" class="comm-color-swatch" data-comm-swatch="${hex}" style="background-color:${hex};" aria-label="Renk ${hex}"></button>
    `).join('');

    const html = `
    <div class="modal fade" id="globalCreateCommunityModal" tabindex="-1" aria-hidden="true">
      <div class="modal-dialog modal-dialog-centered">
        <div class="modal-content rounded-4 shadow">
          <div class="modal-header border-bottom-0 pb-2">
            <h5 class="modal-title fw-bold"><i class="bi bi-people-fill text-primary me-2" aria-hidden="true"></i>Yeni Topluluk Oluştur</h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Kapat"></button>
          </div>
          <form id="globalCreateCommunityForm">
            <div class="modal-body pt-1">
              <div class="welcome-preview-card mb-3">
                <div id="globalCommPreviewAvatar" class="community-avatar flex-shrink-0" style="width:44px;height:44px;font-size:1.1rem;background-color:#4a76a8;">O</div>
                <div class="min-w-0 flex-grow-1">
                  <div class="d-flex align-items-center gap-2 flex-wrap">
                    <span id="globalCommPreviewSlug" class="fw-bold small text-primary">n/ornek_topluluk</span>
                    <span class="text-muted small">&middot;</span>
                    <span id="globalCommPreviewTitle" class="fw-semibold small text-truncate">Örnek Topluluk</span>
                  </div>
                  <div id="globalCommPreviewDesc" class="small text-muted text-truncate">Topluluk açıklaması burada görünür.</div>
                </div>
              </div>

              <div class="mb-3">
                <label class="form-label small fw-semibold" for="globalCommDisplayName">Görünen Başlık</label>
                <input type="text" id="globalCommDisplayName" class="form-control bg-soft" placeholder="Örn: Oyun Geliştirme" minlength="3" maxlength="64" required>
              </div>
              <div class="mb-3">
                <label class="form-label small fw-semibold" for="globalCommName">Kısa Ad (n/...)</label>
                <div class="input-group">
                  <span class="input-group-text bg-soft text-muted fw-semibold">n/</span>
                  <input type="text" id="globalCommName" class="form-control bg-soft" placeholder="oyun_gelistirme" minlength="3" maxlength="24" pattern="[a-z0-9_]+" required>
                </div>
                <div id="globalCommSlugStatus" class="small mt-1 text-muted">Yalnızca küçük harf, rakam ve alt çizgi (_).</div>
              </div>
              <div class="mb-3">
                <label class="form-label small fw-semibold" for="globalCommDescription">Açıklama</label>
                <textarea id="globalCommDescription" class="form-control bg-soft" rows="2" maxlength="500" placeholder="Bu topluluk ne hakkında?"></textarea>
              </div>
              <div>
                <label class="form-label small fw-semibold d-block">Tema Rengi</label>
                <div class="d-flex align-items-center flex-wrap gap-2">
                  ${swatchesHtml}
                  <input type="color" id="globalCommColor" class="form-control form-control-color" value="#4a76a8" title="Özel renk seç">
                </div>
              </div>
            </div>
            <div class="modal-footer border-top-0">
              <button type="button" class="btn btn-soft rounded-pill px-3" data-bs-dismiss="modal">İptal</button>
              <button type="submit" id="globalCommSubmitBtn" class="btn btn-primary rounded-pill px-4 fw-semibold">Oluştur</button>
            </div>
          </form>
        </div>
      </div>
    </div>`;

    document.body.insertAdjacentHTML('beforeend', html);

    const displayInput = document.getElementById('globalCommDisplayName');
    const slugInput = document.getElementById('globalCommName');
    const descInput = document.getElementById('globalCommDescription');
    const colorInput = document.getElementById('globalCommColor');

    displayInput?.addEventListener('input', () => {
        if (!slugManuallyEdited && slugInput) {
            const generated = slugifyCommunityName(displayInput.value);
            slugInput.value = generated;
            scheduleCheck(generated);
        }
        updatePreview();
    });

    slugInput?.addEventListener('input', () => {
        slugManuallyEdited = slugInput.value.trim().length > 0;
        const normalized = slugInput.value.toLowerCase().replace(/[^a-z0-9_]/g, '');
        if (normalized !== slugInput.value) slugInput.value = normalized;
        updatePreview();
        scheduleCheck(normalized);
    });

    descInput?.addEventListener('input', updatePreview);

    colorInput?.addEventListener('input', () => {
        syncSwatches(colorInput.value);
        updatePreview();
    });

    document.getElementById('globalCreateCommunityModal')?.addEventListener('click', (e) => {
        const swatch = e.target.closest('[data-comm-swatch]');
        if (!swatch || !colorInput) return;
        colorInput.value = swatch.dataset.commSwatch;
        syncSwatches(colorInput.value);
        updatePreview();
    });

    document.getElementById('globalCreateCommunityForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = document.getElementById('globalCommSubmitBtn');
        const name = slugInput.value.trim().toLowerCase();
        const display_name = displayInput.value.trim();
        const description = descInput.value.trim();
        const banner_color = colorInput.value;

        if (btn) btn.disabled = true;
        try {
            const created = await apiFetch('/communities', {
                method: 'POST',
                body: { name, display_name, description, banner_color }
            });
            window.bootstrap.Modal.getOrCreateInstance(document.getElementById('globalCreateCommunityModal')).hide();
            showToast(`n/${created.name} topluluğu oluşturuldu!`, 'success');
            if (typeof activeOnCreated === 'function') {
                const cb = activeOnCreated;
                activeOnCreated = null;
                await cb(created);
            } else {
                window.location.href = communityUrl(created.name);
            }
        } catch (err) {
            showToast(err.message || 'Topluluk oluşturulamadı.', 'danger');
            syncSubmitButton();
        }
    });
}

export function openCreateCommunityModal({ initialDisplayName = '', initialName = '', onCreated = null } = {}) {
    if (!requireAuthOrRedirect()) return;
    ensureModal();
    activeOnCreated = typeof onCreated === 'function' ? onCreated : null;

    const displayInput = document.getElementById('globalCommDisplayName');
    const slugInput = document.getElementById('globalCommName');
    const descInput = document.getElementById('globalCommDescription');
    const colorInput = document.getElementById('globalCommColor');

    const derivedSlug = initialName ? slugifyCommunityName(initialName) : slugifyCommunityName(initialDisplayName);
    slugManuallyEdited = Boolean(initialName);

    if (displayInput) displayInput.value = initialDisplayName || '';
    if (slugInput) slugInput.value = derivedSlug || '';
    if (descInput) descInput.value = '';
    if (colorInput) {
        colorInput.value = '#4a76a8';
        syncSwatches('#4a76a8');
    }

    updatePreview();
    void runAvailabilityCheck(derivedSlug || '');
    window.bootstrap.Modal.getOrCreateInstance(document.getElementById('globalCreateCommunityModal')).show();
    setTimeout(() => (initialDisplayName ? slugInput : displayInput)?.focus(), 180);
}
