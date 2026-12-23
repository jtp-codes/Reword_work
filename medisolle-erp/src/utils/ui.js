/**
 * Accessible UI Primitives: Modal Stack, Toasts, Confirm Dialogs, Theme Toggle & Helpers
 * Built natively without Bootstrap JS so stacked modals, z-index, Escape, and backdrops never glitch.
 */

import { esc } from './formatters.js';
import { icon } from './icons.js';

const modalStack = [];

function getModalRoot() {
    let root = document.getElementById('modalRoot');
    if (!root) {
        root = document.createElement('div');
        root.id = 'modalRoot';
        document.body.appendChild(root);
    }
    return root;
}

function getToastRoot() {
    let root = document.getElementById('toastRoot');
    if (!root) {
        root = document.createElement('div');
        root.id = 'toastRoot';
        root.className = 'toast-container';
        root.setAttribute('aria-live', 'polite');
        document.body.appendChild(root);
    }
    return root;
}

/**
 * Open a stacked modal dialog.
 * @returns {{ el: HTMLElement, close: Function, setBody: Function }}
 */
export function openModal({
    title = '',
    subtitle = '',
    body = '',
    footer = '',
    size = 'md', // 'sm' | 'md' | 'lg' | 'xl'
    closeOnBackdrop = true,
    onClose = null,
    id = ''
}) {
    const root = getModalRoot();
    const depth = modalStack.length;
    const zIndex = 1050 + depth * 20;

    const overlay = document.createElement('div');
    overlay.className = 'ms-modal-overlay';
    overlay.style.zIndex = String(zIndex);
    if (id) overlay.dataset.modalId = id;

    overlay.innerHTML = `
        <div class="ms-modal-dialog ms-modal-${esc(size)}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
            <div class="ms-modal-header">
                <div class="ms-modal-titles">
                    <h3 class="ms-modal-title">${esc(title)}</h3>
                    ${subtitle ? `<p class="ms-modal-subtitle">${esc(subtitle)}</p>` : ''}
                </div>
                <button type="button" class="ms-modal-close" data-modal-close aria-label="Close dialog">
                    ${icon('close', 18)}
                </button>
            </div>
            <div class="ms-modal-body">${body}</div>
            ${footer ? `<div class="ms-modal-footer">${footer}</div>` : ''}
        </div>
    `;

    root.appendChild(overlay);
    document.body.classList.add('modal-open');

    // Animate in
    requestAnimationFrame(() => overlay.classList.add('open'));

    const entry = { overlay, onClose, closed: false };
    modalStack.push(entry);

    const close = () => {
        if (entry.closed) return;
        entry.closed = true;
        const idx = modalStack.indexOf(entry);
        if (idx >= 0) modalStack.splice(idx, 1);
        overlay.classList.remove('open');
        setTimeout(() => {
            overlay.remove();
            if (modalStack.length === 0) document.body.classList.remove('modal-open');
        }, 160);
        if (typeof onClose === 'function') onClose();
    };

    overlay.querySelector('[data-modal-close]')?.addEventListener('click', close);
    overlay.querySelectorAll('[data-dismiss-modal]').forEach(btn => btn.addEventListener('click', close));
    if (closeOnBackdrop) {
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) close();
        });
    }

    // Focus first input or close button
    setTimeout(() => {
        const focusable = overlay.querySelector('input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled])');
        if (focusable) focusable.focus({ preventScroll: true });
    }, 60);

    return {
        el: overlay,
        close,
        bodyEl: overlay.querySelector('.ms-modal-body'),
        footerEl: overlay.querySelector('.ms-modal-footer'),
        setBody(html) {
            const b = overlay.querySelector('.ms-modal-body');
            if (b) b.innerHTML = html;
        }
    };
}

/** Close top-most modal */
export function closeTopModal() {
    const top = modalStack[modalStack.length - 1];
    if (top) top.close();
}

/** Close all open modals */
export function closeAllModals() {
    while (modalStack.length > 0) {
        modalStack[modalStack.length - 1].close();
    }
}

if (typeof document !== 'undefined') {
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && modalStack.length > 0) {
            e.preventDefault();
            closeTopModal();
        }
    });
}

/** Toast notification */
export function toast(message, type = 'info', duration = 3800) {
    const root = getToastRoot();
    const el = document.createElement('div');
    const iconName = type === 'success' ? 'checkCircle' : type === 'error' ? 'alertTriangle' : type === 'warning' ? 'alertTriangle' : 'info';
    el.className = `ms-toast ms-toast-${type}`;
    el.innerHTML = `
        <span class="ms-toast-icon">${icon(iconName, 18)}</span>
        <span class="ms-toast-msg">${esc(message)}</span>
        <button type="button" class="ms-toast-close" aria-label="Dismiss">${icon('close', 14)}</button>
    `;
    root.appendChild(el);
    requestAnimationFrame(() => el.classList.add('show'));

    const remove = () => {
        el.classList.remove('show');
        setTimeout(() => el.remove(), 220);
    };
    el.querySelector('.ms-toast-close')?.addEventListener('click', remove);
    if (duration > 0) setTimeout(remove, duration);
}

/** Promise-based confirm dialog (replaces ugly native window.confirm) */
export function confirmDialog({
    title = 'Confirm Action',
    message = 'Are you sure you want to continue?',
    confirmText = 'Confirm',
    cancelText = 'Cancel',
    variant = 'primary' // 'primary' | 'danger'
} = {}) {
    return new Promise((resolve) => {
        let settled = false;
        const modal = openModal({
            title,
            size: 'sm',
            body: `<p class="confirm-text">${esc(message)}</p>`,
            footer: `
                <button type="button" class="btn btn-outline" data-action="cancel">${esc(cancelText)}</button>
                <button type="button" class="btn ${variant === 'danger' ? 'btn-danger' : 'btn-primary'}" data-action="confirm">${esc(confirmText)}</button>
            `,
            onClose: () => {
                if (!settled) { settled = true; resolve(false); }
            }
        });
        modal.el.querySelector('[data-action="cancel"]').addEventListener('click', () => {
            if (!settled) { settled = true; modal.close(); resolve(false); }
        });
        modal.el.querySelector('[data-action="confirm"]').addEventListener('click', () => {
            if (!settled) { settled = true; modal.close(); resolve(true); }
        });
    });
}

/** Light/Dark theme persistence */
const THEME_KEY = 'medisolle_theme';

export function initTheme() {
    const saved = localStorage.getItem(THEME_KEY);
    const theme = saved === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', theme);
    return theme;
}

export function toggleTheme() {
    const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem(THEME_KEY, next);
    window.dispatchEvent(new CustomEvent('medisolle:themechange', { detail: next }));
    return next;
}

export function getTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

/** Simple debounce helper */
export function debounce(fn, wait = 180) {
    let timer;
    return (...args) => {
        clearTimeout(timer);
        timer = setTimeout(() => fn(...args), wait);
    };
}

/** Status badge HTML helper */
export function statusBadge(status) {
    const s = String(status || 'Unknown');
    const key = s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    return `<span class="badge badge-${esc(key)}">${esc(s)}</span>`;
}

/** Empty state HTML helper */
export function emptyState(iconName, title, description, actionHtml = '') {
    return `
        <div class="empty-state">
            <div class="empty-state-icon">${icon(iconName, 28)}</div>
            <h4>${esc(title)}</h4>
            <p>${esc(description)}</p>
            ${actionHtml ? `<div class="empty-state-action">${actionHtml}</div>` : ''}
        </div>
    `;
}

/** Trigger client-side download of a Blob */
export function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Compress an uploaded image file to JPEG Base64 dataURL for compact IndexedDB storage */
export function compressImageToDataURL(file, maxWidth = 1280, quality = 0.78) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Failed to read image file.'));
        reader.onload = () => {
            const img = new Image();
            img.onerror = () => reject(new Error('Invalid or corrupted image file.'));
            img.onload = () => {
                let w = img.width;
                let h = img.height;
                if (w > maxWidth) {
                    h = Math.round((h * maxWidth) / w);
                    w = maxWidth;
                }
                const canvas = document.createElement('canvas');
                canvas.width = w;
                canvas.height = h;
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = '#FFFFFF';
                ctx.fillRect(0, 0, w, h);
                ctx.drawImage(img, 0, 0, w, h);
                resolve(canvas.toDataURL('image/jpeg', quality));
            };
            img.src = reader.result;
        };
        reader.readAsDataURL(file);
    });
}

/** Read a file (e.g. PDF) as Base64 dataURL */
export function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Failed to read file.'));
        reader.onload = () => resolve(reader.result);
        reader.readAsDataURL(file);
    });
}
