import { escapeHtml } from './sanitize.js';

function ensureContainer() {
    let container = document.getElementById('needitToastContainer');
    if (!container) {
        container = document.createElement('div');
        container.id = 'needitToastContainer';
        container.className = 'toast-container position-fixed bottom-0 end-0 p-3';
        container.style.zIndex = '1100';
        document.body.appendChild(container);
    }
    return container;
}

export function showToast(message, variant = 'primary') {
    const container = ensureContainer();
    const bgMap = {
        primary: 'text-bg-primary',
        success: 'text-bg-success',
        danger: 'text-bg-danger',
        warning: 'text-bg-warning',
        info: 'text-bg-info'
    };
    const cls = bgMap[variant] || 'text-bg-primary';

    const el = document.createElement('div');
    el.className = `toast align-items-center ${cls} border-0 shadow`;
    el.setAttribute('role', 'alert');
    el.innerHTML = `
        <div class="d-flex">
            <div class="toast-body">${escapeHtml(message)}</div>
            <button type="button" class="btn-close ${variant === 'warning' ? '' : 'btn-close-white'} me-2 m-auto" data-bs-dismiss="toast"></button>
        </div>
    `;
    container.appendChild(el);

    if (window.bootstrap?.Toast) {
        const toast = new window.bootstrap.Toast(el, { delay: 3500 });
        el.addEventListener('hidden.bs.toast', () => el.remove());
        toast.show();
    } else {
        setTimeout(() => el.remove(), 3500);
    }
}
