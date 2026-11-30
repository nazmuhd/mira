/* Shared colour-palette markup so the contextual bar, the in-editor toolbar
   and the pen picker all use the same circular swatches. */

import { escapeHtml } from '../lib.js';

/** Normalise hex / rgb() / rgba() values so active-state comparisons work. */
export function normalizeColor(value) {
  if (!value) return '';
  const raw = String(value).trim().toLowerCase();
  const rgb = raw.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (rgb) {
    return `#${[1, 2, 3]
      .map((index) => Number(rgb[index]).toString(16).padStart(2, '0'))
      .join('')}`;
  }
  return raw;
}

export function paletteMarkup(title, colors, current, allowNone = false) {
  const active = normalizeColor(current);
  const none = !current || current === 'transparent' || current === 'none';
  return `
    <div class="popover-title">${escapeHtml(title)}</div>
    <div class="palette">
      ${allowNone
        ? `<button class="swatch is-none${none ? ' is-active' : ''}" data-color="transparent" aria-label="No color"></button>`
        : ''}
      ${colors
        .map(
          (color) =>
            `<button class="swatch${normalizeColor(color) === active ? ' is-active' : ''}" data-color="${escapeHtml(color)}" style="background:${escapeHtml(color)}" aria-label="${escapeHtml(color)}"></button>`,
        )
        .join('')}
    </div>`;
}
