import { ic, escapeHtml } from '../lib.js';

let hideTimer = 0;

export function toast(message, { type = 'default', duration = 2400 } = {}) {
  const el = document.getElementById('toast');
  if (!el) return;
  const iconName = type === 'error' ? 'info' : type === 'success' ? 'check' : 'info';
  el.classList.toggle('is-error', type === 'error');
  el.innerHTML = `<span class="toast-icon">${ic(iconName, 15)}</span><span>${escapeHtml(message)}</span>`;
  el.classList.add('show');
  clearTimeout(hideTimer);
  hideTimer = window.setTimeout(() => el.classList.remove('show'), duration);
}
