import { escapeHtml } from './sanitize.js';

function ensureConfirmModal() {
    let modal = document.getElementById('needitConfirmModal');
    if (modal) return modal;

    document.body.insertAdjacentHTML('beforeend', `
    <div class="modal fade" id="needitConfirmModal" tabindex="-1" aria-hidden="true">
      <div class="modal-dialog modal-dialog-centered modal-sm">
        <div class="modal-content rounded-4 shadow">
          <div class="modal-header border-bottom-0 pb-1">
            <h6 class="modal-title fw-bold d-flex align-items-center gap-2" id="needitConfirmTitle">
              <i class="bi bi-exclamation-circle text-danger" aria-hidden="true"></i>
              <span>Onayla</span>
            </h6>
            <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Kapat"></button>
          </div>
          <div class="modal-body pt-1 pb-2">
            <p class="small text-muted mb-0" id="needitConfirmMessage"></p>
          </div>
          <div class="modal-footer border-top-0 pt-2">
            <button type="button" class="btn btn-sm btn-soft rounded-pill px-3" id="needitConfirmCancelBtn" data-bs-dismiss="modal">İptal</button>
            <button type="button" class="btn btn-sm btn-danger rounded-pill px-3 fw-semibold" id="needitConfirmOkBtn">Onayla</button>
          </div>
        </div>
      </div>
    </div>`);

    return document.getElementById('needitConfirmModal');
}

export function confirmDialog({
    title = 'Onayla',
    message = 'Bu işlemi yapmak istediğinize emin misiniz?',
    confirmLabel = 'Onayla',
    cancelLabel = 'İptal',
    variant = 'danger'
} = {}) {
    const modalEl = ensureConfirmModal();
    const titleSpan = modalEl.querySelector('#needitConfirmTitle span');
    const titleIcon = modalEl.querySelector('#needitConfirmTitle i');
    const msgEl = modalEl.querySelector('#needitConfirmMessage');
    const okBtn = modalEl.querySelector('#needitConfirmOkBtn');
    const cancelBtn = modalEl.querySelector('#needitConfirmCancelBtn');

    if (titleSpan) titleSpan.textContent = title;
    if (titleIcon) {
        const iconVariant = variant === 'primary' ? 'bi-question-circle text-primary' : 'bi-exclamation-circle text-danger';
        titleIcon.className = `bi ${iconVariant}`;
    }
    if (msgEl) msgEl.innerHTML = escapeHtml(message);
    if (cancelBtn) cancelBtn.textContent = cancelLabel;
    if (okBtn) {
        okBtn.textContent = confirmLabel;
        okBtn.className = `btn btn-sm btn-${escapeHtml(variant)} rounded-pill px-3 fw-semibold`;
    }

    if (!window.bootstrap?.Modal) {
        return Promise.resolve(false);
    }

    const instance = window.bootstrap.Modal.getOrCreateInstance(modalEl);

    return new Promise((resolve) => {
        let settled = false;

        const finish = (result) => {
            if (settled) return;
            settled = true;
            okBtn?.removeEventListener('click', onConfirm);
            modalEl.removeEventListener('hidden.bs.modal', onHidden);
            resolve(result);
        };

        const onConfirm = () => {
            finish(true);
            instance.hide();
        };

        const onHidden = () => {
            finish(false);
        };

        okBtn?.addEventListener('click', onConfirm);
        modalEl.addEventListener('hidden.bs.modal', onHidden);
        instance.show();
    });
}
