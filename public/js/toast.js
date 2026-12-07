import { escapeHtml } from './sanitize.js';

function ensureContainer() {
    let container = document.getElementById('needitToastContainer');
    if (!container) {
        container = document.createElement('div');
        container.id = 'needitToastContainer';
        container.className = 'toast-container position-fixed bottom-0 end-0 p-3 needit-toast-container';
        container.style.zIndex = '1100';
        document.body.appendChild(container);
    }
    return container;
}

export function showToast(message, variant = 'primary', options = {}) {
    const container = ensureContainer();
    const bgMap = {
        primary: 'text-bg-primary',
        success: 'text-bg-success',
        danger: 'text-bg-danger',
        warning: 'text-bg-warning',
        info: 'text-bg-info'
    };
    const iconMap = {
        primary: 'bi-bell-fill',
        success: 'bi-check-circle-fill',
        danger: 'bi-x-circle-fill',
        warning: 'bi-exclamation-triangle-fill',
        info: 'bi-info-circle-fill'
    };

    const cls = bgMap[variant] || 'text-bg-primary';
    const icon = iconMap[variant] || 'bi-bell-fill';
    const hasAction = Boolean(options?.actionLabel && typeof options?.onAction === 'function');
    const delay = Number.isFinite(options?.delay) ? options.delay : (hasAction ? 5000 : 3500);

    const el = document.createElement('div');
    el.className = `toast align-items-center ${cls} border-0 shadow`;
    el.setAttribute('role', 'alert');
    el.innerHTML = `
        <div class="d-flex align-items-center">
            <div class="toast-body d-flex align-items-center gap-2 flex-grow-1">
                <i class="bi ${icon}" aria-hidden="true"></i>
                <span>${escapeHtml(message)}</span>
            </div>
            ${hasAction ? `<button type="button" class="btn btn-sm toast-action-btn rounded-pill px-2 py-0 me-1 text-nowrap">${escapeHtml(options.actionLabel)}</button>` : ''}
            <button type="button" class="btn-close ${variant === 'warning' ? '' : 'btn-close-white'} me-2 m-auto" data-bs-dismiss="toast" aria-label="Kapat"></button>
        </div>
    `;
    container.appendChild(el);

    const toastInstance = window.bootstrap?.Toast
        ? new window.bootstrap.Toast(el, { delay })
        : null;

    if (hasAction) {
        const actionBtn = el.querySelector('.toast-action-btn');
        actionBtn?.addEventListener('click', () => {
            actionBtn.disabled = true;
            try {
                options.onAction();
            } finally {
                if (toastInstance) toastInstance.hide();
                else el.remove();
            }
        });
    }

    if (toastInstance) {
        el.addEventListener('hidden.bs.toast', () => el.remove());
        toastInstance.show();
    } else {
        setTimeout(() => el.remove(), delay);
    }
}
