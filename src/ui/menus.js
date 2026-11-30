/* Small floating-UI toolkit: popovers, menus, modals and confirm dialogs.
   Kept dependency-free so the whole thing works offline. */

import { escapeHtml, hydrateIcons, ic } from '../lib.js';

let activePopover = null;
let activeModal = null;

/* -------------------------------------------------------------------------- */
/* Popovers                                                                   */
/* -------------------------------------------------------------------------- */

export function closePopover() {
  if (!activePopover) return;
  const { el, onDown, onKey, onResize, onClose } = activePopover;
  activePopover = null;
  el.remove();
  document.removeEventListener('pointerdown', onDown, true);
  document.removeEventListener('keydown', onKey, true);
  window.removeEventListener('resize', onResize);
  onClose?.();
}

export function isPopoverOpen(anchor) {
  return Boolean(activePopover && (!anchor || activePopover.anchor === anchor));
}

export function togglePopover(anchor, options) {
  if (activePopover && activePopover.anchor === anchor) {
    closePopover();
    return null;
  }
  return openPopover({ anchor, ...options });
}

/**
 * Opens a floating panel next to an anchor.
 * @param {object} opts
 * @param {HTMLElement} opts.anchor
 * @param {string} opts.html
 * @param {string} [opts.className]
 * @param {'start'|'center'|'end'} [opts.align]
 * @param {'bottom'|'top'|'right'|'left'} [opts.side]
 */
export function openPopover({
  anchor,
  html,
  className = 'popover',
  align = 'center',
  side = 'bottom',
  offset = 8,
  onMount,
  onClose,
}) {
  closePopover();
  const el = document.createElement('div');
  el.className = className;
  el.innerHTML = html;
  document.getElementById('popoverLayer').appendChild(el);
  hydrateIcons(el);

  if (anchor && anchor !== document.body) {
    positionPopover(el, anchor.getBoundingClientRect(), align, side, offset);
  }

  const onDown = (event) => {
    if (el.contains(event.target) || (anchor && anchor.contains(event.target))) return;
    closePopover();
  };
  const onKey = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      closePopover();
    }
  };
  const onResize = () => closePopover();

  setTimeout(() => document.addEventListener('pointerdown', onDown, true), 0);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', onResize);

  activePopover = { el, anchor, onDown, onKey, onResize, onClose };
  onMount?.(el);
  return el;
}

function placeFixed(el, left, top) {
  const box = el.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const x = Math.min(Math.max(8, left), Math.max(8, vw - box.width - 8));
  const y = Math.min(Math.max(8, top), Math.max(8, vh - box.height - 8));
  el.style.left = `${Math.round(x)}px`;
  el.style.top = `${Math.round(y)}px`;
}

function positionPopover(el, rect, align, side, offset) {
  const box = el.getBoundingClientRect();
  let left;
  let top;

  if (side === 'right' || side === 'left') {
    left = side === 'right' ? rect.right + offset : rect.left - box.width - offset;
    if (align === 'start') top = rect.top;
    else if (align === 'end') top = rect.bottom - box.height;
    else top = rect.top + rect.height / 2 - box.height / 2;
  } else {
    top = side === 'top' ? rect.top - box.height - offset : rect.bottom + offset;
    if (align === 'start') left = rect.left;
    else if (align === 'end') left = rect.right - box.width;
    else left = rect.left + rect.width / 2 - box.width / 2;
  }
  placeFixed(el, left, top);
}

/* -------------------------------------------------------------------------- */
/* Menus                                                                      */
/* -------------------------------------------------------------------------- */

function itemByPath(items, path) {
  let list = items;
  let item = null;
  for (const part of String(path).split('.')) {
    item = list?.[Number(part)];
    if (!item) return null;
    list = item.children;
  }
  return item;
}

function menuMarkup(items, parentPath = '') {
  return items
    .map((item, index) => {
      const path = parentPath ? `${parentPath}.${index}` : String(index);
      if (item.separator) return '<div class="menu-sep"></div>';
      if (item.header) return `<div class="popover-title">${escapeHtml(item.header)}</div>`;
      const icon = item.icon ? ic(item.icon, 15) : '';
      const hasChildren = Array.isArray(item.children) && item.children.length > 0;
      const shortcut = item.shortcut ? `<kbd>${escapeHtml(item.shortcut)}</kbd>` : '';
      const cls = `menu-item${item.danger ? ' is-danger' : ''}${hasChildren ? ' has-sub' : ''}`;
      const disabled = item.disabled ? ' disabled' : '';
      const expanded = hasChildren ? ' aria-haspopup="menu" aria-expanded="false"' : '';
      const trailing = hasChildren
        ? `<span class="menu-chevron">${ic('chevron-right', 14)}</span>`
        : shortcut;
      const button = `<button class="${cls}" data-menu-path="${path}"${disabled}${expanded}>
        <span class="mi">${icon}</span>
        <span class="menu-label">${escapeHtml(item.label)}</span>
        ${trailing}
      </button>`;
      if (!hasChildren) return button;
      return `<div class="menu-entry">${button}<div class="submenu menu" data-submenu="${path}">${menuMarkup(item.children, path)}</div></div>`;
    })
    .join('');
}

function positionSubmenu(entry) {
  const submenu = entry.querySelector(':scope > .submenu');
  if (!submenu) return;
  submenu.classList.remove('flip-x');
  submenu.style.top = '';
  const rect = submenu.getBoundingClientRect();
  const host = entry.getBoundingClientRect();
  if (rect.right > window.innerWidth - 8) submenu.classList.add('flip-x');
  if (rect.bottom > window.innerHeight - 8) {
    const nextTop = Math.min(0, window.innerHeight - 8 - rect.height - host.top);
    submenu.style.top = `${nextTop}px`;
  }
}

function bindMenu(el, items, close) {
  const setExpanded = (button, value) => {
    if (button?.hasAttribute('aria-expanded')) button.setAttribute('aria-expanded', String(value));
  };

  const onClick = (event) => {
    const button = event.target.closest('[data-menu-path]');
    if (!button) return;
    const item = itemByPath(items, button.dataset.menuPath);
    if (!item || item.disabled) return;
    if (item.children?.length) {
      const entry = button.closest('.menu-entry');
      if (!entry) return;
      const open = !entry.classList.contains('is-open');
      for (const sibling of entry.parentElement?.querySelectorAll(':scope > .menu-entry.is-open') || []) {
        if (sibling !== entry) {
          sibling.classList.remove('is-open');
          setExpanded(sibling.querySelector(':scope > .menu-item'), false);
        }
      }
      entry.classList.toggle('is-open', open);
      setExpanded(button, open);
      return;
    }
    if (item.closeOnSelect === false) {
      item.action?.();
      return;
    }
    close();
    requestAnimationFrame(() => item.action?.());
  };

  const onOver = (event) => {
    const entry = event.target.closest('.menu-entry');
    if (!entry || !el.contains(entry)) return;
    if (entry.contains(event.relatedTarget)) return;
    for (const sibling of entry.parentElement?.querySelectorAll(':scope > .menu-entry.is-open') || []) {
      if (sibling !== entry) {
        sibling.classList.remove('is-open');
        setExpanded(sibling.querySelector(':scope > .menu-item'), false);
      }
    }
    entry.classList.add('is-open');
    setExpanded(entry.querySelector(':scope > .menu-item'), true);
    positionSubmenu(entry);
  };

  const onOut = (event) => {
    const entry = event.target.closest('.menu-entry');
    if (!entry || entry.contains(event.relatedTarget)) return;
    entry.classList.remove('is-open');
    setExpanded(entry.querySelector(':scope > .menu-item'), false);
  };

  const onKey = (event) => {
    const button = event.target.closest('[data-menu-path]');
    if (!button) return;
    const item = itemByPath(items, button.dataset.menuPath);
    const entry = button.closest('.menu-entry');
    if (!item || !entry) return;
    if (event.key === 'ArrowRight' && item.children?.length) {
      event.preventDefault();
      entry.classList.add('is-open');
      setExpanded(button, true);
      positionSubmenu(entry);
      entry.querySelector(':scope > .submenu .menu-item')?.focus();
    } else if (event.key === 'ArrowLeft' && entry.parentElement?.closest('.menu-entry')) {
      event.preventDefault();
      const parent = entry.parentElement.closest('.menu-entry');
      parent.classList.remove('is-open');
      setExpanded(parent.querySelector(':scope > .menu-item'), false);
      parent.querySelector(':scope > .menu-item')?.focus();
    }
  };

  el.addEventListener('click', onClick);
  el.addEventListener('pointerover', onOver);
  el.addEventListener('pointerout', onOut);
  el.addEventListener('keydown', onKey);
  return () => {
    el.removeEventListener('click', onClick);
    el.removeEventListener('pointerover', onOver);
    el.removeEventListener('pointerout', onOut);
    el.removeEventListener('keydown', onKey);
  };
}

/** Context / board menu anchored to fixed screen coordinates. */
export function openMenuAt(x, y, items) {
  closePopover();
  const menu = document.createElement('div');
  menu.className = 'popover menu';
  menu.innerHTML = menuMarkup(items);
  document.getElementById('popoverLayer').appendChild(menu);
  hydrateIcons(menu);
  placeFixed(menu, x + 2, y + 2);

  const onDown = (event) => {
    if (menu.contains(event.target)) return;
    closePopover();
  };
  const onKey = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      closePopover();
    }
  };
  const onResize = () => closePopover();

  setTimeout(() => document.addEventListener('pointerdown', onDown, true), 0);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', onResize);

  activePopover = { el: menu, anchor: menu, onDown, onKey, onResize };
  bindMenu(menu, items, closePopover);
  return menu;
}

/** Dropdown attached to a toolbar button. */
export function openMenuFor(anchor, items, { align = 'start', side = 'bottom' } = {}) {
  return togglePopover(anchor, {
    html: `<div class="menu">${menuMarkup(items)}</div>`,
    className: 'popover',
    align,
    side,
    offset: 6,
    onMount: (el) => {
      const inner = el.querySelector('.menu');
      bindMenu(inner || el, items, closePopover);
    },
  });
}

/* -------------------------------------------------------------------------- */
/* Modals                                                                     */
/* -------------------------------------------------------------------------- */

function modalShell({ title, subtitle = '', body = '', footer = '', wide = false, floating = false, position = null }) {
  const backdrop = document.createElement('div');
  backdrop.className = `modal-backdrop${floating ? ' is-floating' : ''}`;
  backdrop.innerHTML = `
    <div class="modal${wide ? ' is-wide' : ''}${floating ? ' is-floating' : ''}" role="dialog" aria-modal="true" aria-labelledby="modal-title" tabindex="-1">
      <div class="modal-head">
        <div>
          <div class="modal-title" id="modal-title">${escapeHtml(title)}</div>
          ${subtitle ? `<div class="modal-sub">${escapeHtml(subtitle)}</div>` : ''}
        </div>
        <button class="modal-close" data-modal-close aria-label="Close">${ic('x', 17)}</button>
      </div>
      <div class="modal-body">${body}</div>
      ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
    </div>`;
  if (floating && position) {
    const modal = backdrop.querySelector('.modal');
    modal.style.left = `${Math.max(12, position.x)}px`;
    modal.style.top = `${Math.max(60, position.y)}px`;
  }
  document.getElementById('modalLayer').appendChild(backdrop);
  hydrateIcons(backdrop);
  return backdrop;
}

function focusModal(backdrop) {
  requestAnimationFrame(() => {
    const modal = backdrop.querySelector('.modal');
    const target =
      backdrop.querySelector('[data-autofocus]') ||
      modal ||
      backdrop.querySelector('.modal-close');
    // Never let initial focus scroll a long dialog to its footer.
    target?.focus({ preventScroll: true });
    if (modal) {
      modal.scrollTop = 0;
      const body = modal.querySelector('.modal-body');
      if (body) body.scrollTop = 0;
    }
  });
}

function trapTab(backdrop, event) {
  if (event.key !== 'Tab') return;
  const focusables = backdrop.querySelectorAll(
    'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
  );
  if (!focusables.length) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

export function closeModal() {
  if (!activeModal) return;
  const current = activeModal;
  activeModal = null;
  if (current.close) current.close();
  else current.backdrop.remove();
  document.removeEventListener('keydown', current.onKey, true);
  current.onClose?.();
  const previous = current.previousFocus;
  if (previous && previous.isConnected && typeof previous.focus === 'function') {
    previous.focus({ preventScroll: true });
  }
}

export function openModal({ title, subtitle, body, footer, wide, floating = false, position = null, onMount, onClose }) {
  if (activeModal) closeModal();
  closePopover();
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const backdrop = modalShell({ title, subtitle, body, footer, wide, floating, position });

  const onKey = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeModal();
      return;
    }
    trapTab(backdrop, event);
  };
  backdrop.addEventListener('pointerdown', (event) => {
    if (event.target === backdrop) closeModal();
  });
  backdrop.querySelector('[data-modal-close]')?.addEventListener('click', closeModal);
  document.addEventListener('keydown', onKey, true);

  activeModal = { backdrop, onKey, onClose, previousFocus };
  focusModal(backdrop);
  onMount?.(backdrop);
  return backdrop;
}

export function confirmDialog({ title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    if (activeModal) closeModal();
    closePopover();
    const backdrop = modalShell({
      title,
      body: `<div class="modal-sub" style="margin:0">${escapeHtml(message)}</div>`,
      footer: `
        <button class="btn btn-secondary" data-cancel>${escapeHtml(cancelLabel)}</button>
        <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-confirm data-autofocus>${escapeHtml(
          confirmLabel,
        )}</button>`,
    });

    let settled = false;
    const cleanup = () => {
      backdrop.remove();
      document.removeEventListener('keydown', onKey, true);
      if (activeModal?.backdrop === backdrop) activeModal = null;
    };
    const finish = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        finish(false);
        return;
      }
      trapTab(backdrop, event);
    };

    backdrop.addEventListener('pointerdown', (event) => {
      if (event.target === backdrop) finish(false);
    });
    backdrop.querySelector('[data-modal-close]')?.addEventListener('click', () => finish(false));
    backdrop.querySelector('[data-cancel]')?.addEventListener('click', () => finish(false));
    backdrop.querySelector('[data-confirm]')?.addEventListener('click', () => finish(true));
    document.addEventListener('keydown', onKey, true);

    activeModal = {
      backdrop,
      onKey,
      close: () => finish(false),
    };
    focusModal(backdrop);
  });
}

export function modalIsOpen() {
  return Boolean(activeModal);
}
