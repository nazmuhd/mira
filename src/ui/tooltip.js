/* Single floating tooltip layer. Replaces the old per-element CSS pseudo
   tooltips so long hint text is never clipped and the bubble can flip away
   from the viewport edge. */

let tipEl = null;
let current = null;
let timer = 0;
let initialized = false;

function ensureElement() {
  if (tipEl) return tipEl;
  tipEl = document.createElement('div');
  tipEl.className = 'ui-tooltip';
  tipEl.id = 'uiTooltip';
  tipEl.setAttribute('role', 'tooltip');
  document.body.appendChild(tipEl);
  return tipEl;
}

function hide() {
  clearTimeout(timer);
  timer = 0;
  current = null;
  tipEl?.classList.remove('is-visible');
}

function place(target) {
  const el = ensureElement();
  const rect = target.getBoundingClientRect();
  const box = el.getBoundingClientRect();
  const preference = target.getAttribute('data-tip-pos') || 'right';
  let x;
  let y;

  if (preference === 'top') {
    x = rect.left + rect.width / 2 - box.width / 2;
    y = rect.top - box.height - 9;
  } else if (preference === 'left') {
    x = rect.left - box.width - 10;
    y = rect.top + rect.height / 2 - box.height / 2;
  } else {
    x = rect.right + 10;
    y = rect.top + rect.height / 2 - box.height / 2;
  }

  if (preference !== 'left' && x + box.width > window.innerWidth - 8) {
    x = rect.left - box.width - 10;
  }
  if (preference === 'top' && y < 8) {
    y = rect.bottom + 9;
  }
  x = Math.max(8, Math.min(window.innerWidth - box.width - 8, x));
  if (y < 8) y = rect.bottom + 9;
  y = Math.max(8, Math.min(window.innerHeight - box.height - 8, y));

  el.style.left = `${Math.round(x)}px`;
  el.style.top = `${Math.round(y)}px`;
}

function show(target) {
  const text = target?.getAttribute('data-tip');
  if (!text) return;
  if (target.closest('[hidden], .is-hidden')) return;
  clearTimeout(timer);
  current = target;
  const el = ensureElement();
  if (el.textContent !== text) el.textContent = text;
  el.classList.remove('is-visible');
  // Measure before positioning.
  el.style.left = '0px';
  el.style.top = '0px';
  place(target);
  requestAnimationFrame(() => {
    if (current === target) el.classList.add('is-visible');
  });
}

function schedule(target, immediate = false) {
  clearTimeout(timer);
  if (immediate) {
    show(target);
    return;
  }
  timer = setTimeout(() => show(target), 260);
}

export function initTooltips() {
  if (initialized) return;
  initialized = true;
  ensureElement();

  document.addEventListener('pointerover', (event) => {
    const target = event.target.closest?.('[data-tip]');
    if (!target) return;
    if (target === current) return;
    if (event.relatedTarget && target.contains(event.relatedTarget)) return;
    schedule(target);
  });

  document.addEventListener('pointerout', (event) => {
    const target = event.target.closest?.('[data-tip]');
    if (!target) return;
    if (event.relatedTarget && target.contains(event.relatedTarget)) return;
    hide();
  });

  document.addEventListener('focusin', (event) => {
    const target = event.target.closest?.('[data-tip]');
    if (target) schedule(target, true);
  });

  document.addEventListener('focusout', hide);
  document.addEventListener('pointerdown', hide, true);
  window.addEventListener('scroll', hide, true);
  window.addEventListener('resize', hide);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hide();
  });
}

export function refreshTooltips() {
  hide();
}
