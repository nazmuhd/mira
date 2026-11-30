/* Contextual toolbar that floats above the current selection. */

import { state, selectedObjects, selectedConnectors } from '../state.js';
import {
  STICKY_FILLS,
  SHAPE_FILLS,
  INK_COLORS,
  FONT_SIZES,
  FONT_SIZE_LABELS,
  selectionBounds,
  resolveTextColor,
} from '../board.js';
import { worldToScreen } from '../camera.js';
import { commit } from '../history.js';
import { startEditing } from '../editing.js';
import {
  duplicateSelection,
  deleteSelectedItems,
  copySelection,
  cutSelection,
  pasteClipboard,
  hasClipboard,
  bringSelectionToFront,
  sendSelectionToBack,
  replaceImagePicker,
  lockSelection,
  hideSelection,
  groupSelectionAction,
  ungroupSelectionAction,
  exportFramePNG,
} from '../io.js';
import { selectionHasGroup, selectionGroups } from '../groups.js';
import { alignSelection, distributeSelection, setStickySize, convertSticky } from '../actions.js';
import { openCropDialog } from './crop-dialog.js';
import { startPresentation } from '../present.js';
import { openCommentThread } from '../extras.js';
import { ic, hydrateIcons, clamp, on, MOD_KEY, escapeHtml } from '../lib.js';
import { FONT_FAMILIES, fontStackFor } from '../text-layout.js';
import { scaleRichTextSize, stripRichFormatting } from '../rich-text.js';
import { openMenuFor, openPopover, closePopover } from './menus.js';
import { paletteMarkup } from './color-palette.js';

let bar = null;
let barSize = { w: 320, h: 42 };

export function initSelectionBar() {
  bar = document.getElementById('selectionBar');
  if (!bar) return;
  on('selection', refresh);
  on('change', refresh);
  on('editing', refresh);
  on('frame', reposition);
  on('tool', refresh);
  window.addEventListener('resize', reposition);
  refresh();
}

function context() {
  const objects = selectedObjects();
  const connectors = selectedConnectors();
  const kinds = new Set(objects.map((obj) => obj.type));
  const single = objects.length === 1 ? objects[0] : null;
  return {
    objects,
    connectors,
    kinds,
    single,
    onlySticky: objects.length > 0 && kinds.size === 1 && kinds.has('sticky'),
    onlyShape: objects.length > 0 && kinds.size === 1 && kinds.has('shape'),
    onlyText: objects.length > 0 && kinds.size === 1 && kinds.has('text'),
    onlyImage: objects.length > 0 && kinds.size === 1 && kinds.has('image'),
    onlyFrame: objects.length > 0 && kinds.size === 1 && kinds.has('frame'),
    onlyLine: objects.length > 0 && kinds.size === 1 && kinds.has('line'),
    onlyConnector: objects.length === 0 && connectors.length > 0,
  };
}

function refresh() {
  if (!bar) return;
  if (state.editingId || state.selection.size === 0) {
    bar.hidden = true;
    return;
  }
  const ctx = context();
  if (ctx.objects.length === 0 && ctx.connectors.length === 0) {
    bar.hidden = true;
    return;
  }

  bar.hidden = false;
  bar.innerHTML = buildBar(ctx);
  hydrateIcons(bar);
  bind(ctx);
  barSize = { w: bar.offsetWidth || 320, h: bar.offsetHeight || 42 };
  reposition();
}

function buildBar(ctx) {
  const { objects, connectors, single } = ctx;
  const parts = [];
  const first = objects[0];

  if (ctx.onlySticky || ctx.onlyShape || ctx.onlyText || ctx.onlyLine || ctx.onlyConnector || ctx.onlyFrame) {
    const swatchColor = ctx.onlySticky
      ? first.fill
      : ctx.onlyShape || ctx.onlyFrame
        ? first.fill
        : ctx.onlyText
          ? first.color
          : ctx.onlyLine
            ? first.color
            : connectors[0]?.color;
    parts.push(
      swatchButton(
        'fillSwatch',
        swatchColor,
        ctx.onlyShape || ctx.onlyFrame ? 'Background color' : 'Color',
      ),
    );
  }

  if (ctx.onlyShape) {
    parts.push(swatchButton('borderSwatch', first.stroke, 'Border color'));
    parts.push(
      swatchButton(
        'textSwatch',
        resolveTextColor(first, state.settings.theme === 'dark'),
        'Text color',
      ),
    );
  }

  if (ctx.onlySticky || ctx.onlyShape || ctx.onlyText) {
    if (parts.length) parts.push('<span class="sb-sep"></span>');
    const sizeIndex = FONT_SIZES.indexOf(first.fontSize);
    const label = sizeIndex >= 0 ? FONT_SIZE_LABELS[sizeIndex] : String(Math.round(first.fontSize || 16));
    parts.push(
      `<button class="sb-font" data-act="fontSize" data-tip="Text size" data-tip-pos="bottom" aria-label="Text size">
        <span>${label}</span><span class="chev">${ic('chevron-down', 12)}</span>
      </button>`,
    );
    const allBold = objects.every((obj) => obj.bold);
    const allItalic = objects.every((obj) => obj.italic);
    parts.push(
      `<button class="sb-btn${allBold ? ' is-active' : ''}" data-act="bold" data-tip="Bold" data-tip-pos="bottom" aria-label="Bold">
        ${ic('bold', 16)}
      </button>`,
      `<button class="sb-btn${allItalic ? ' is-active' : ''}" data-act="italic" data-tip="Italic" data-tip-pos="bottom" aria-label="Italic">
        ${ic('italic', 16)}
      </button>`,
    );
    const align = first.align || 'left';
    const alignIcon = align === 'center' ? 'align-center' : align === 'right' ? 'align-right' : 'align-left';
    parts.push(
      `<button class="sb-btn" data-act="align" data-tip="Align text" data-tip-pos="bottom" aria-label="Align text">
        ${ic(alignIcon, 16)}
      </button>`,
    );
  }

  if (ctx.onlyLine || ctx.onlyConnector) {
    parts.push('<span class="sb-sep"></span>');
    const width = ctx.onlyLine ? first.width : connectors[0].width;
    parts.push(
      `<button class="sb-font" data-act="width" data-tip="Line width" data-tip-pos="bottom" aria-label="Line width">
        <span>${width}px</span><span class="chev">${ic('chevron-down', 12)}</span>
      </button>`,
      `<button class="sb-btn${connectors.every((c) => c.dashed) ? ' is-active' : ''}" data-act="dash"
        data-tip="Dashed line" data-tip-pos="bottom" aria-label="Dashed line">
        ${ic('minus', 16)}
      </button>`,
    );
    const startArrow = ctx.onlyLine ? Boolean(first.arrowStart) : connectors.every((c) => c.arrowStart);
    const endArrow = ctx.onlyLine ? first.arrowEnd !== false : connectors.every((c) => c.arrowEnd !== false);
    parts.push(
      `<button class="sb-btn${startArrow ? ' is-active' : ''}" data-act="arrowStart" data-tip="Start arrow" data-tip-pos="bottom" aria-label="Toggle start arrow">
        ${ic('chevron-left', 16)}
      </button>`,
      `<button class="sb-btn${endArrow ? ' is-active' : ''}" data-act="arrowEnd" data-tip="End arrow" data-tip-pos="bottom" aria-label="Toggle end arrow">
        ${ic('chevron-right', 16)}
      </button>`,
    );
    if (ctx.onlyConnector) {
      const routing = connectors[0].routing || 'curved';
      parts.push(
        `<button class="sb-btn" data-act="routing" data-tip="Routing: ${routing}" data-tip-pos="bottom" aria-label="Change connector routing">
          ${ic('spline', 16)}
        </button>`,
        `<button class="sb-btn" data-act="label" data-tip="Connector label" data-tip-pos="bottom" aria-label="Edit connector label">
          ${ic('type', 16)}
        </button>`,
      );
    }
  }

  if (ctx.single?.type === 'comment') {
    parts.push(
      `<button class="sb-btn" data-act="openComment" data-tip="Open comment" data-tip-pos="bottom" aria-label="Open comment">
        ${ic('comment', 16)}
      </button>`,
    );
  }

  if (ctx.onlyImage) {
    parts.push(
      `<button class="sb-btn" data-act="crop" data-tip="Crop image" data-tip-pos="bottom" aria-label="Crop image">
        ${ic('crop', 16)}
      </button>`,
      `<button class="sb-btn" data-act="fit" data-tip="${first.fit === 'contain' ? 'Fill frame' : 'Fit image'}" data-tip-pos="bottom" aria-label="Fit mode">
        ${ic('maximize-2', 16)}
      </button>`,
      `<button class="sb-btn${first.aspectLocked ? ' is-active' : ''}" data-act="aspect" data-tip="Lock aspect ratio" data-tip-pos="bottom" aria-label="Lock aspect ratio">
        ${ic(first.aspectLocked ? 'lock' : 'unlock', 16)}
      </button>`,
      `<button class="sb-btn" data-act="replace" data-tip="Replace image" data-tip-pos="bottom" aria-label="Replace image">
        ${ic('refresh', 16)}
      </button>`,
    );
  }

  if (ctx.onlyFrame) {
    parts.push(
      `<button class="sb-btn" data-act="presentFrame" data-tip="Present frame" data-tip-pos="bottom" aria-label="Present frame">
        ${ic('play', 16)}
      </button>`,
      `<button class="sb-btn" data-act="exportFrame" data-tip="Export frame as PNG" data-tip-pos="bottom" aria-label="Export frame as PNG">
        ${ic('download', 16)}
      </button>`,
      `<button class="sb-btn" data-act="rename" data-tip="Rename frame" data-tip-pos="bottom" aria-label="Rename frame">
        ${ic('pencil', 16)}
      </button>`,
    );
  }

  if (ctx.objects.length > 1 && parts.length === 0) {
    parts.push(`<span class="sb-title">${ctx.objects.length + ctx.connectors.length} selected</span>`);
  }

  parts.push('<span class="sb-sep"></span>');
  if (ctx.objects.length >= 2) {
    parts.push(
      `<button class="sb-btn" data-act="alignMenu" data-tip="Align &amp; distribute" data-tip-pos="bottom" aria-label="Align and distribute">
        ${ic('align-left-edge', 16)}
      </button>`,
    );
  }
  const allLocked = ctx.objects.length > 0 && ctx.objects.every((obj) => obj.locked);
  if (ctx.objects.length > 0) {
    parts.push(
      `<button class="sb-btn" data-act="lock" data-tip="${allLocked ? 'Unlock' : 'Lock'}" data-tip-pos="bottom" aria-label="${allLocked ? 'Unlock' : 'Lock'}">
        ${ic(allLocked ? 'unlock' : 'lock', 16)}
      </button>`,
      `<button class="sb-btn" data-act="duplicate" data-tip="Duplicate" data-tip-pos="bottom" aria-label="Duplicate">
        ${ic('copy', 16)}
      </button>`,
    );
  }
  parts.push(
    `<button class="sb-btn is-danger" data-act="delete" data-tip="Delete" data-tip-pos="bottom" aria-label="Delete">
      ${ic('trash-2', 16)}
    </button>`,
    `<button class="sb-btn" data-act="more" data-tip="More options" data-tip-pos="bottom" aria-label="More options">
      ${ic('more-horizontal', 16)}
    </button>`,
  );

  return parts.join('');
}

function swatchButton(act, color, label) {
  const none = !color || color === 'transparent' || color === 'none';
  const background = none ? '' : `background:${escapeHtml(color)}`;
  return `<button class="sb-swatch-btn" data-act="${act}" data-tip="${escapeHtml(label)}" data-tip-pos="bottom" aria-label="${escapeHtml(label)}">
    <span class="sb-swatch${none ? ' is-none' : ''}" style="${background}"></span>
  </button>`;
}

function bind(ctx) {
  bar.querySelectorAll('[data-act]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      const act = button.dataset.act;
      switch (act) {
        case 'fillSwatch':
          openFillPalette(button, ctx);
          break;
        case 'borderSwatch':
          openBorderPalette(button, ctx);
          break;
        case 'textSwatch':
          openShapeTextPalette(button, ctx);
          break;
        case 'fontSize':
          openFontSizes(button, ctx);
          break;
        case 'bold':
          toggleField(ctx.objects, 'bold');
          break;
        case 'italic':
          toggleField(ctx.objects, 'italic');
          break;
        case 'align':
          cycleAlign(ctx.objects);
          break;
        case 'width':
          openWidths(button, ctx);
          break;
        case 'dash':
          toggleDash(ctx);
          break;
        case 'arrowStart':
          toggleArrow(ctx, 'arrowStart');
          break;
        case 'arrowEnd':
          toggleArrow(ctx, 'arrowEnd');
          break;
        case 'routing':
          cycleRouting(ctx);
          break;
        case 'label':
          if (ctx.connectors[0]) openConnectorLabel(button, ctx.connectors[0]);
          break;
        case 'replace':
          replaceImagePicker(ctx.single.id);
          break;
        case 'crop':
          if (ctx.single) openCropDialog(ctx.single);
          break;
        case 'openComment':
          if (ctx.single) openCommentThread(ctx.single);
          break;
        case 'fit':
          for (const obj of ctx.objects) {
            if (obj.type !== 'image') continue;
            obj.fit = obj.fit === 'contain' ? 'cover' : 'contain';
          }
          commit();
          break;
        case 'aspect':
          for (const obj of ctx.objects) {
            if (obj.type !== 'image') continue;
            obj.aspectLocked = !obj.aspectLocked;
          }
          commit();
          break;
        case 'rename':
          startEditing(ctx.single.id);
          break;
        case 'presentFrame':
          if (ctx.single) startPresentation(ctx.single.id);
          break;
        case 'exportFrame':
          if (ctx.single) exportFramePNG(ctx.single.id);
          break;
        case 'duplicate':
          duplicateSelection();
          break;
        case 'alignMenu':
          openAlignPopover(button);
          break;
        case 'lock': {
          const allLocked = ctx.objects.every((obj) => obj.locked);
          lockSelection(!allLocked);
          break;
        }
        case 'delete':
          deleteSelectedItems();
          break;
        case 'more':
          openMoreMenu(button, ctx);
          break;
        default:
          break;
      }
    });
  });
}

/* -------------------------------------------------------------------------- */
/* Palettes                                                                   */
/* -------------------------------------------------------------------------- */

function bindPalette(el, onPick) {
  el.querySelectorAll('[data-color]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      onPick(button.dataset.color);
      closePopover();
      commit();
    });
  });
}

function openFillPalette(anchor, ctx) {
  const first = ctx.objects[0];
  if (ctx.onlySticky) {
    const html = paletteMarkup('Note color', STICKY_FILLS, first.fill);
    const el = openPopover({ anchor, html, side: 'top', align: 'center', className: 'popover' });
    bindPalette(el, (color) => {
      for (const obj of ctx.objects) obj.fill = color;
    });
    return;
  }

  if (ctx.onlyShape) {
    const html = paletteMarkup('Fill color', SHAPE_FILLS, first.fill, true);
    const el = openPopover({ anchor, html, side: 'top', align: 'center', className: 'popover' });
    bindPalette(el, (color) => {
      for (const obj of ctx.objects) obj.fill = color;
    });
    return;
  }

  if (ctx.onlyFrame) {
    const html = paletteMarkup('Frame background', SHAPE_FILLS, first.fill, true);
    const el = openPopover({ anchor, html, side: 'top', align: 'center', className: 'popover' });
    bindPalette(el, (color) => {
      for (const obj of ctx.objects) obj.fill = color;
    });
    return;
  }

  if (ctx.onlyText) {
    const html = paletteMarkup(
      'Text color',
      INK_COLORS,
      resolveTextColor(first, state.settings.theme === 'dark'),
    );
    const el = openPopover({ anchor, html, side: 'top', align: 'center', className: 'popover' });
    bindPalette(el, (color) => {
      for (const obj of ctx.objects) {
        obj.color = color;
        obj.colorCustom = true;
      }
    });
    return;
  }

  const current = ctx.onlyLine ? ctx.objects[0].color : ctx.connectors[0]?.color;
  const html = paletteMarkup('Line color', INK_COLORS, current);
  const el = openPopover({ anchor, html, side: 'top', align: 'center', className: 'popover' });
  bindPalette(el, (color) => {
    for (const obj of ctx.objects) obj.color = color;
    for (const conn of ctx.connectors) conn.color = color;
  });
}

function openBorderPalette(anchor, ctx) {
  const first = ctx.objects[0];
  const html = paletteMarkup('Border color', INK_COLORS, first.stroke, true);
  const el = openPopover({ anchor, html, side: 'top', align: 'center', className: 'popover' });
  bindPalette(el, (color) => {
    for (const obj of ctx.objects) {
      obj.stroke = color === 'transparent' ? 'transparent' : color;
      if (color === 'transparent') obj.strokeWidth = 0;
      else if (!obj.strokeWidth) obj.strokeWidth = 2;
    }
  });
}

function openShapeTextPalette(anchor, ctx) {
  const first = ctx.objects[0];
  const html = paletteMarkup(
    'Text color',
    INK_COLORS,
    resolveTextColor(first, state.settings.theme === 'dark'),
  );
  const el = openPopover({ anchor, html, side: 'top', align: 'center', className: 'popover' });
  bindPalette(el, (color) => {
    for (const obj of ctx.objects) {
      obj.textColor = color;
      obj.textColorCustom = true;
    }
  });
}

function openFontSizes(anchor, ctx) {
  const current = ctx.objects[0].fontSize;
  const html = `<div class="font-list">
    ${FONT_SIZES.map((size, index) => {
      const label = FONT_SIZE_LABELS[index];
      return `<button class="font-opt${Math.abs(size - current) < 0.6 ? ' is-active' : ''}" data-size="${size}">
        <span class="fl">${label}</span><span style="font-size:${Math.min(20, size)}px">Aa</span>
      </button>`;
    }).join('')}
  </div>`;
  const el = openPopover({ anchor, html, side: 'top', align: 'center', className: 'popover' });
  el.querySelectorAll('[data-size]').forEach((button) => {
    button.addEventListener('click', () => {
      const size = Number(button.dataset.size);
      for (const obj of ctx.objects) {
        const previous = Number(obj.fontSize) || 16;
        if (obj.rich && size > 0 && previous > 0) {
          obj.rich = scaleRichTextSize(obj.rich, size / previous);
        }
        obj.fontSize = size;
      }
      closePopover();
      commit();
    });
  });
}

function textTargets(objects) {
  return objects.filter((obj) => ['sticky', 'text', 'shape'].includes(obj.type));
}

function openFontFamilies(anchor, ctx) {
  const targets = textTargets(ctx.objects);
  if (!targets.length) return;
  const current = targets[0].fontFamily || 'sans';
  const labels = { sans: 'Inter', serif: 'Serif', mono: 'Mono', hand: 'Handwriting', display: 'Display' };
  const html = `<div class="popover-title">Font family</div>
    <div class="font-list">
      ${FONT_FAMILIES.map(
        (family) => `<button class="font-opt${family === current ? ' is-active' : ''}" data-family="${family}">
          <span class="fl" style="font-family:${fontStackFor(family)}">${labels[family] || family}</span>
          <span style="font-size:20px;font-family:${fontStackFor(family)}">Aa</span>
        </button>`,
      ).join('')}
    </div>`;
  const el = openPopover({ anchor, html, side: 'top', align: 'center', className: 'popover' });
  el.querySelectorAll('[data-family]').forEach((button) => {
    button.addEventListener('click', () => {
      for (const obj of targets) obj.fontFamily = button.dataset.family;
      closePopover();
      commit();
    });
  });
}

function openLineSpacings(anchor, ctx) {
  const targets = textTargets(ctx.objects);
  if (!targets.length) return;
  const current = targets[0].lineHeight || 1.35;
  const values = [0.95, 1.1, 1.25, 1.35, 1.5, 1.75, 2];
  const html = `<div class="popover-title">Line spacing</div>
    <div class="font-list">
      ${values.map(
        (value) => `<button class="font-opt${Math.abs(value - current) < 0.03 ? ' is-active' : ''}" data-line-height="${value}">
          <span class="fl">${value.toFixed(2).replace(/0$/, '')}</span>
          <span style="display:flex;flex-direction:column;gap:${Math.max(1, (value - 0.9) * 6)}px;width:34px">
            <span style="height:2px;background:#3b3b4b;border-radius:2px"></span>
            <span style="height:2px;background:#3b3b4b;border-radius:2px"></span>
            <span style="height:2px;background:#3b3b4b;border-radius:2px"></span>
          </span>
        </button>`,
      ).join('')}
    </div>`;
  const el = openPopover({ anchor, html, side: 'top', align: 'center', className: 'popover' });
  el.querySelectorAll('[data-line-height]').forEach((button) => {
    button.addEventListener('click', () => {
      for (const obj of targets) obj.lineHeight = Number(button.dataset.lineHeight);
      closePopover();
      commit();
    });
  });
}

function openWidths(anchor, ctx) {
  const current = ctx.onlyLine ? ctx.objects[0].width : ctx.connectors[0]?.width;
  const html = `<div class="popover-title">Line width</div>
    <div class="font-list">
      ${[1, 2, 3, 5, 8]
        .map(
          (width) =>
            `<button class="font-opt${width === current ? ' is-active' : ''}" data-width="${width}">
              <span style="display:inline-block;width:44px;height:${2 + width}px;background:#3b3b4b;border-radius:99px"></span>
              <span style="font-size:11px;color:#8b8b99">${width}px</span>
            </button>`,
        )
        .join('')}
    </div>`;
  const el = openPopover({ anchor, html, side: 'top', align: 'center', className: 'popover' });
  el.querySelectorAll('[data-width]').forEach((button) => {
    button.addEventListener('click', () => {
      const width = Number(button.dataset.width);
      for (const obj of ctx.objects) obj.width = width;
      for (const conn of ctx.connectors) conn.width = width;
      closePopover();
      commit();
    });
  });
}

/* -------------------------------------------------------------------------- */
/* Small mutations                                                            */
/* -------------------------------------------------------------------------- */

function toggleField(objects, field) {
  const all = objects.every((obj) => obj[field]);
  for (const obj of objects) {
    obj[field] = !all;
    if (all && obj.rich) obj.rich = stripRichFormatting(obj.rich, field);
  }
  commit();
}

function cycleAlign(objects) {
  const order = ['left', 'center', 'right'];
  const current = objects[0].align || 'left';
  const next = order[(order.indexOf(current) + 1) % order.length];
  for (const obj of objects) obj.align = next;
  commit();
}

function toggleDash(ctx) {
  const all = ctx.connectors.length > 0
    ? ctx.connectors.every((conn) => conn.dashed)
    : ctx.objects.every((obj) => obj.dash);
  for (const conn of ctx.connectors) conn.dashed = !all;
  for (const obj of ctx.objects) obj.dash = !all;
  commit();
}

function toggleArrow(ctx, field) {
  const targets = [...ctx.connectors, ...ctx.objects.filter((obj) => obj.type === 'line')];
  const all = targets.length > 0 && targets.every((obj) => Boolean(obj[field]));
  for (const target of targets) target[field] = !all;
  commit();
}

function cycleRouting(ctx) {
  const order = ['curved', 'straight', 'orthogonal'];
  const current = ctx.connectors[0]?.routing || 'curved';
  const next = order[(order.indexOf(current) + 1) % order.length];
  for (const conn of ctx.connectors) conn.routing = next;
  commit();
}

function openConnectorLabel(anchor, conn) {
  const el = openPopover({
    anchor,
    html: `<div class="popover-title">Connector label</div>
      <input class="search-field" data-label-input maxlength="240" placeholder="Add a label…" value="${escapeHtml(conn.label || '')}">
      <div style="display:flex;justify-content:flex-end;margin-top:8px">
        <button class="btn btn-primary btn-sm" data-label-save>Save</button>
      </div>`,
    side: 'top',
    align: 'center',
  });
  const input = el.querySelector('[data-label-input]');
  const save = () => {
    conn.label = input.value.trim();
    closePopover();
    commit();
  };
  el.querySelector('[data-label-save]')?.addEventListener('click', save);
  input?.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Enter') {
      event.preventDefault();
      save();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closePopover();
    }
  });
  requestAnimationFrame(() => {
    input?.focus();
    input?.select();
  });
}

function openAlignPopover(anchor) {
  const html = `
    <div class="popover-title">Align</div>
    <div class="align-grid">
      ${[
        ['left', 'align-left-edge', 'Align left'],
        ['center', 'align-center-edge', 'Align centre'],
        ['right', 'align-right-edge', 'Align right'],
        ['top', 'align-top-edge', 'Align top'],
        ['middle', 'align-middle-edge', 'Align middle'],
        ['bottom', 'align-bottom-edge', 'Align bottom'],
      ]
        .map(
          ([mode, icon, label]) =>
            `<button class="shape-opt" data-align="${mode}" data-tip="${label}" data-tip-pos="bottom" aria-label="${label}">${ic(icon, 18)}</button>`,
        )
        .join('')}
    </div>
    <div class="popover-title">Distribute</div>
    <div class="align-grid">
      <button class="shape-opt" data-distribute="x" data-tip="Distribute horizontally" data-tip-pos="bottom" aria-label="Distribute horizontally">${ic('distribute-h', 18)}</button>
      <button class="shape-opt" data-distribute="y" data-tip="Distribute vertically" data-tip-pos="bottom" aria-label="Distribute vertically">${ic('distribute-v', 18)}</button>
    </div>`;
  const el = openPopover({ anchor, html, side: 'top', align: 'center' });
  el.querySelectorAll('[data-align]').forEach((button) => {
    button.addEventListener('click', () => {
      closePopover();
      alignSelection(button.dataset.align);
    });
  });
  el.querySelectorAll('[data-distribute]').forEach((button) => {
    button.addEventListener('click', () => {
      closePopover();
      distributeSelection(button.dataset.distribute);
    });
  });
}

function openTagEditor(anchor, ctx) {
  const first = ctx.objects.find((obj) => obj.type === 'sticky');
  const el = openPopover({
    anchor,
    html: `<div class="popover-title">Tags</div>
      <input class="search-field" data-tag-input placeholder="design, research, Q3" value="${escapeHtml((first?.tags || []).join(', '))}">
      <div style="display:flex;justify-content:flex-end;margin-top:8px">
        <button class="btn btn-primary btn-sm" data-tag-save>Save tags</button>
      </div>`,
    side: 'top',
    align: 'end',
  });
  const input = el.querySelector('[data-tag-input]');
  el.querySelector('[data-tag-save]')?.addEventListener('click', () => {
    const tags = [...new Set(input.value.split(',').map((tag) => tag.trim()).filter(Boolean))].slice(0, 10);
    for (const obj of ctx.objects) {
      if (obj.type === 'sticky') obj.tags = tags.map((tag) => tag.slice(0, 24));
    }
    closePopover();
    commit();
  });
  input?.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Enter') {
      event.preventDefault();
      el.querySelector('[data-tag-save]')?.click();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closePopover();
    }
  });
  requestAnimationFrame(() => {
    input?.focus();
    input?.select();
  });
}

function openMoreMenu(anchor, ctx) {
  const items = [];
  if (ctx.single && ['sticky', 'text', 'shape', 'frame'].includes(ctx.single.type)) {
    items.push({ label: 'Edit text', icon: 'pencil', shortcut: 'Enter', action: () => startEditing(ctx.single.id) });
    items.push({ separator: true });
  }
  if (textTargets(ctx.objects).length) {
    items.push({ label: 'Font family', icon: 'type', action: () => openFontFamilies(anchor, ctx) });
    items.push({ label: 'Line spacing', icon: 'align-left', action: () => openLineSpacings(anchor, ctx) });
    items.push({ separator: true });
  }
  items.push({ label: 'Copy', icon: 'copy', shortcut: `${MOD_KEY} C`, disabled: ctx.objects.length === 0, action: copySelection });
  items.push({ label: 'Cut', icon: 'scissors', shortcut: `${MOD_KEY} X`, disabled: ctx.objects.length === 0, action: cutSelection });
  items.push({ label: 'Paste', icon: 'clipboard-paste', shortcut: `${MOD_KEY} V`, disabled: !hasClipboard(), action: () => pasteClipboard() });
  items.push({ separator: true });
  items.push({ label: 'Bring to front', icon: 'bring-to-front', action: bringSelectionToFront });
  items.push({ label: 'Send to back', icon: 'send-to-back', action: sendSelectionToBack });
  items.push({ separator: true });
  if (ctx.objects.length >= 2) {
    items.push({ label: 'Group', icon: 'layers', shortcut: `${MOD_KEY} G`, action: groupSelectionAction });
  }
  if (selectionHasGroup()) {
    items.push({
      label: selectionGroups().length === 1 ? 'Ungroup' : 'Ungroup all',
      icon: 'layers',
      shortcut: `${MOD_KEY} Shift G`,
      action: ungroupSelectionAction,
    });
  }
  const allLocked = ctx.objects.every((obj) => obj.locked);
  items.push({
    label: allLocked ? 'Unlock' : 'Lock',
    icon: allLocked ? 'unlock' : 'lock',
    action: () => lockSelection(!allLocked),
  });
  items.push({
    label: 'Hide',
    icon: 'layers',
    action: () => hideSelection(true),
  });
  if (ctx.objects.some((obj) => obj.rotation)) {
    items.push({
      label: 'Reset rotation',
      icon: 'refresh',
      action: () => {
        for (const obj of ctx.objects) obj.rotation = 0;
        commit();
      },
    });
  }
  if (ctx.objects.length > 0 && ctx.objects.every((obj) => obj.type === 'sticky')) {
    items.push({ separator: true });
    items.push({ header: 'Note size' });
    items.push({ label: 'Small', icon: 'sticky-note', action: () => setStickySize('s') });
    items.push({ label: 'Medium', icon: 'sticky-note', action: () => setStickySize('m') });
    items.push({ label: 'Large', icon: 'sticky-note', action: () => setStickySize('l') });
    items.push({ label: 'Extra large', icon: 'sticky-note', action: () => setStickySize('xl') });
    items.push({ separator: true });
    items.push({ label: 'Convert to text', icon: 'type', action: () => convertSticky('text') });
    items.push({ label: 'Convert to shape', icon: 'square-round', action: () => convertSticky('shape') });
    items.push({ label: 'Edit tags', icon: 'layers', action: () => openTagEditor(anchor, ctx) });
  }
  items.push({ separator: true });
  items.push({ label: 'Delete', icon: 'trash-2', shortcut: 'Del', danger: true, action: deleteSelectedItems });
  openMenuFor(anchor, items, { side: 'top', align: 'end' });
}

function reposition() {
  if (!bar || bar.hidden) return;
  if (state.editingId || state.selection.size === 0) {
    bar.style.visibility = 'hidden';
    return;
  }
  const bounds = selectionBounds();
  if (!bounds) {
    bar.style.visibility = 'hidden';
    return;
  }
  const topLeft = worldToScreen(bounds.x, bounds.y);
  const bottomRight = worldToScreen(bounds.x + bounds.w, bounds.y + bounds.h);
  const vh = window.innerHeight;
  if (bottomRight.y < 52 || topLeft.y > vh - 68) {
    bar.style.visibility = 'hidden';
    return;
  }
  bar.style.visibility = 'visible';

  const barW = barSize.w || 320;
  const barH = barSize.h || 42;
  let left = (topLeft.x + bottomRight.x) / 2 - barW / 2;
  left = clamp(left, 8, window.innerWidth - barW - 8);

  const hasFrame = selectedObjects().some((obj) => obj.type === 'frame');
  const labelOffset = hasFrame ? 26 * state.camera.zoom : 0;
  const rotatable = selectedObjects().some((obj) =>
    ['sticky', 'text', 'shape', 'image'].includes(obj.type),
  );
  const rotateOffset = rotatable ? 44 : 0;
  let top = topLeft.y - barH - 14 - labelOffset - rotateOffset;
  if (top < 60) top = bottomRight.y + 14;
  top = clamp(top, 60, vh - barH - 72);

  bar.style.left = `${Math.round(left)}px`;
  bar.style.top = `${Math.round(top)}px`;
}

export { refresh as refreshSelectionBar };
