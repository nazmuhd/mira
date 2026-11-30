/* Left tool rail + tool-specific option popovers (shapes, pen, sticky colors). */

import { state } from './state.js';
import { on, emit, ic } from './lib.js';
import { closePopover, isPopoverOpen, openPopover } from './ui/menus.js';
import {
  SHAPE_KINDS,
  STICKY_FILLS,
  INK_COLORS,
} from './board.js';
import { openImagePicker } from './io.js';

const TOOL_HINTS = {
  select: 'Click to select · Shift+click to multi-select · Drag to move',
  lasso: 'Draw a loop around the objects you want to select',
  pan: 'Drag to pan the board · Scroll to pan · Ctrl+Scroll to zoom',
  sticky: 'Click anywhere to add a sticky note',
  shape: 'Drag to draw a shape · Click for a default size',
  text: 'Click to place a text box',
  pen: 'Draw freehand on the canvas',
  eraser: 'Drag over objects to erase them',
  connect: 'Drag from one object to another to connect them',
  comment: 'Click anywhere to leave a comment',
  frame: 'Drag to create a frame · Double-click its label to rename',
  image: 'Add an image from your device',
};

let railButtons = [];

export function initToolbar() {
  railButtons = [...document.querySelectorAll('[data-tool]')];
  railButtons.forEach((button) => {
    button.addEventListener('click', () => handleRailClick(button.dataset.tool, button));
  });
  on('tool', () => {
    syncRail();
    document.dispatchEvent(new CustomEvent('miro:tool', { detail: state.tool }));
  });
  syncRail();
}

export function toolHint(tool = state.tool) {
  return TOOL_HINTS[tool] || '';
}

export function setTool(tool) {
  if (!tool) return;
  if (tool === state.tool) {
    syncRail();
    emit('tool');
    return;
  }
  state.tool = tool;
  state.hover = null;
  state.hoverHandle = null;
  closePopover();
  syncRail();
  emit('tool');
}

function syncRail() {
  for (const button of railButtons) {
    button.classList.toggle('is-active', button.dataset.tool === state.tool);
  }
}

function handleRailClick(tool, button) {
  if (tool === 'image') {
    openImagePicker();
    return;
  }

  if (tool === 'shape') {
    const wasOpen = isPopoverOpen(button) && state.tool === 'shape';
    state.tool = 'shape';
    syncRail();
    emit('tool');
    if (wasOpen) closePopover();
    else openShapePicker(button);
    return;
  }

  if (tool === 'pen') {
    const wasOpen = isPopoverOpen(button) && state.tool === 'pen';
    setTool('pen');
    if (wasOpen) closePopover();
    else openPenOptions(button);
    return;
  }

  if (tool === 'sticky') {
    const wasOpen = isPopoverOpen(button) && state.tool === 'sticky';
    setTool('sticky');
    if (wasOpen) closePopover();
    else openStickyOptions(button);
    return;
  }

  setTool(tool);
}

/* -------------------------------------------------------------------------- */
/* Popovers                                                                   */
/* -------------------------------------------------------------------------- */

const shapeIcons = Object.fromEntries(SHAPE_KINDS.map((s) => [s.kind, s.icon]));

function openShapePicker(anchor) {
  const html = `
    <div class="popover-title">Shapes</div>
    <div class="shape-grid">
      ${SHAPE_KINDS.map(
        (shape) => `<button class="shape-opt${state.presets.shape.kind === shape.kind ? ' is-active' : ''}"
          data-shape="${shape.kind}" data-tip="${shape.label}" data-tip-pos="bottom" aria-label="${shape.label}">
          ${ic(shapeIcons[shape.kind] || 'square', 20)}
        </button>`,
      ).join('')}
    </div>`;

  openPopover({
    anchor,
    html,
    align: 'start',
    side: 'right',
    onMount: (el) => {
      el.querySelectorAll('[data-shape]').forEach((button) => {
        button.addEventListener('click', () => {
          state.presets.shape.kind = button.dataset.shape;
          closePopover();
          setTool('shape');
        });
      });
    },
  });
}

function openStickyOptions(anchor) {
  const html = `
    <div class="popover-title">Note color</div>
    <div class="palette">
      ${STICKY_FILLS.map(
        (color) =>
          `<button class="swatch${color === state.presets.sticky.fill ? ' is-active' : ''}" data-color="${color}"
            style="background:${color}" aria-label="Sticky note color" data-tip="Note color" data-tip-pos="right"></button>`,
      ).join('')}
    </div>`;
  openPopover({
    anchor,
    html,
    align: 'center',
    side: 'right',
    onMount: (el) => {
      el.querySelectorAll('[data-color]').forEach((button) => {
        button.addEventListener('click', () => {
          state.presets.sticky.fill = button.dataset.color;
          el.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('is-active', s === button));
          setTimeout(closePopover, 120);
        });
      });
    },
  });
}

function openPenOptions(anchor) {
  const html = `
    <div class="popover-title">Pen color</div>
    <div class="palette">
      ${INK_COLORS.map(
        (color) =>
          `<button class="swatch${color === state.presets.stroke.color ? ' is-active' : ''}" data-pen-color="${color}"
            style="background:${color}" aria-label="Pen color"></button>`,
      ).join('')}
    </div>
    <div class="popover-title">Thickness</div>
    <div class="pen-widths">
      ${[2, 3, 5, 8, 12]
        .map(
          (width) =>
            `<button class="pen-width${state.presets.stroke.width === width ? ' is-active' : ''}" data-pen-width="${width}" aria-label="${width}px">
              <span style="height:${Math.min(10, width)}px"></span>
            </button>`,
        )
        .join('')}
    </div>
    <label class="appearance-check" style="margin-top:8px">
      <input type="checkbox" data-pen-smart ${state.presets.stroke.smart ? 'checked' : ''}>
      <span>Smart drawing (convert to shape/line)</span>
    </label>`;
  openPopover({
    anchor,
    html,
    align: 'center',
    side: 'right',
    onMount: (el) => {
      el.querySelectorAll('[data-pen-color]').forEach((button) => {
        button.addEventListener('click', () => {
          state.presets.stroke.color = button.dataset.penColor;
          el.querySelectorAll('[data-pen-color]').forEach((s) => s.classList.toggle('is-active', s === button));
        });
      });
      el.querySelectorAll('[data-pen-width]').forEach((button) => {
        button.addEventListener('click', () => {
          state.presets.stroke.width = Number(button.dataset.penWidth);
          el.querySelectorAll('[data-pen-width]').forEach((s) => s.classList.toggle('is-active', s === button));
        });
      });
      el.querySelector('[data-pen-smart]')?.addEventListener('change', (event) => {
        state.presets.stroke.smart = event.target.checked;
      });
    },
  });
}

export { TOOL_HINTS };
