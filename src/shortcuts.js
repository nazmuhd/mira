/* Global keyboard shortcuts. Text inputs and the inline editor stop their own
   key events, so this only runs while the board itself has focus. */

import { state, clearSelection, topLevelId, setSelection } from './state.js';
import {
  isEditableTarget,
  hasModal,
} from './lib.js';
import { undo, redo } from './history.js';
import {
  zoomToPercent,
  fitToContent,
  zoomAt,
  setView,
  getViewportSize,
  visibleWorldRect,
} from './camera.js';
import { setTool } from './toolbar.js';
import { startEditing } from './editing.js';
import { cancelInteraction } from './interactions.js';
import { resizeSelectionBy } from './actions.js';
import { objectBounds, selectionBounds } from './board.js';
import {
  copySelection,
  cutSelection,
  pasteClipboard,
  duplicateSelection,
  selectAllObjects,
  deleteSelectedItems,
  nudgeSelection,
  hasClipboard,
  openImagePicker,
  groupSelectionAction,
  ungroupSelectionAction,
} from './io.js';
import { exitGroupScope } from './groups.js';
import { saveNow } from './persist.js';
import { toast } from './ui/toast.js';
import { openHelpDialog } from './ui/chrome.js';
import { openSearch } from './ui/search.js';

const TOOL_KEYS = {
  v: 'select',
  q: 'lasso',
  h: 'pan',
  s: 'sticky',
  t: 'text',
  p: 'pen',
  e: 'eraser',
  c: 'connect',
  n: 'comment',
  f: 'frame',
};

export function initShortcuts() {
  window.addEventListener('keydown', onKeyDown);
}

function onKeyDown(event) {
  if (hasModal()) return;
  if (isEditableTarget(event.target) || isEditableTarget()) return;

  const active = document.activeElement;
  const onButton =
    active &&
    (active.tagName === 'BUTTON' ||
      active.tagName === 'A' ||
      active.tagName === 'INPUT' ||
      active.getAttribute?.('role') === 'button');
  if (onButton && (event.key === 'Enter' || event.key === ' ')) return;

  const mod = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();

  if (!mod && key === 'tab') {
    const activeEl = document.activeElement;
    const canvas = document.getElementById('board');
    if (activeEl === canvas || activeEl === document.body) {
      event.preventDefault();
      focusNextObject(event.shiftKey);
      return;
    }
  }

  if (mod && key === 'z') {
    event.preventDefault();
    if (event.shiftKey) redo();
    else undo();
    return;
  }
  if (mod && key === 'y') {
    event.preventDefault();
    redo();
    return;
  }
  if (mod && key === 'c') {
    if (state.selection.size) {
      event.preventDefault();
      copySelection();
    }
    return;
  }
  if (mod && key === 'x') {
    if (state.selection.size) {
      event.preventDefault();
      cutSelection();
    }
    return;
  }
  if (mod && key === 'v') {
    if (hasClipboard()) {
      event.preventDefault();
      pasteClipboard({ at: state.pointer });
    }
    return;
  }
  if (mod && key === 'd') {
    event.preventDefault();
    duplicateSelection();
    return;
  }
  if (mod && key === 'a') {
    event.preventDefault();
    selectAllObjects();
    return;
  }
  if (mod && key === 'f') {
    event.preventDefault();
    openSearch();
    return;
  }
  if (mod && key === 'g') {
    event.preventDefault();
    if (event.shiftKey) ungroupSelectionAction();
    else groupSelectionAction();
    return;
  }
  if (mod && key === 's') {
    event.preventDefault();
    saveNow();
    toast('Board saved on this device', { type: 'success' });
    return;
  }
  if (mod && (event.key === '+' || event.key === '=')) {
    event.preventDefault();
    zoomAt(window.innerWidth / 2, window.innerHeight / 2, 1.2, { animate: true });
    return;
  }
  if (mod && (event.key === '-' || event.key === '_')) {
    event.preventDefault();
    zoomAt(window.innerWidth / 2, window.innerHeight / 2, 1 / 1.2, { animate: true });
    return;
  }
  if (mod && event.code === 'Digit0') {
    event.preventDefault();
    zoomToPercent(100);
    return;
  }
  if (!mod && event.shiftKey && event.code === 'Digit1') {
    event.preventDefault();
    fitToContent({ animate: true });
    return;
  }

  if (!mod && event.altKey && event.shiftKey && event.key.startsWith('Arrow')) {
    event.preventDefault();
    const step = event.ctrlKey ? 1 : 10;
    const dw = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
    const dh = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
    resizeSelectionBy(dw, dh);
    return;
  }

  if (!mod && event.altKey && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
    event.preventDefault();
    const ids = [...new Set(state.objects.map((obj) => topLevelId(obj.id)))];
    if (!ids.length) return;
    const current = [...state.selection][0];
    const index = current ? ids.indexOf(topLevelId(current)) : -1;
    const next = event.key === 'ArrowRight'
      ? ids[(index + 1 + ids.length) % ids.length]
      : ids[(index - 1 + ids.length) % ids.length];
    setSelection([next]);
    return;
  }

  if (!mod && !event.altKey) {
    if (key === 'delete' || key === 'backspace') {
      if (state.selection.size) {
        event.preventDefault();
        deleteSelectedItems();
      }
      return;
    }
    if (key === 'escape') {
      cancelInteraction();
      if (state.groupScope) {
        exitGroupScope();
        return;
      }
      if (state.selection.size) clearSelection();
      setTool('select');
      return;
    }
    if (key === 'enter') {
      const single =
        state.selection.size === 1
          ? state.objects.find((obj) => state.selection.has(obj.id))
          : null;
      if (single && ['sticky', 'text', 'shape', 'frame'].includes(single.type)) {
        event.preventDefault();
        startEditing(single.id);
      }
      return;
    }
    if (key === '?' || event.key === '?') {
      event.preventDefault();
      openHelpDialog();
      return;
    }
    if (event.key === 'F1') {
      event.preventDefault();
      openHelpDialog();
      return;
    }
    if (key.startsWith('arrow')) {
      if (state.selection.size) {
        event.preventDefault();
        const step = event.shiftKey ? 10 : 1;
        const dx = key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0;
        const dy = key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0;
        nudgeSelection(dx, dy);
      }
      return;
    }
    if (TOOL_KEYS[key]) {
      event.preventDefault();
      setTool(TOOL_KEYS[key]);
      return;
    }
    if (key === 'r') {
      event.preventDefault();
      setTool('shape');
      return;
    }
    if (key === 'a' && !event.metaKey) {
      event.preventDefault();
      state.presets.shape.kind = 'arrow';
      setTool('shape');
      return;
    }
    if (key === 'o') {
      event.preventDefault();
      state.presets.shape.kind = 'ellipse';
      setTool('shape');
      return;
    }
    if (key === 'l') {
      event.preventDefault();
      state.presets.shape.kind = 'line';
      setTool('shape');
      return;
    }
    if (key === 'i') {
      event.preventDefault();
      openImagePicker();
    }
  }
}

function focusNextObject(backwards = false) {
  const units = [];
  const seen = new Set();
  for (const obj of state.objects) {
    const id = topLevelId(obj.id);
    if (seen.has(id)) continue;
    seen.add(id);
    const bounds = objectBounds(obj);
    if (bounds) units.push({ id, bounds });
  }
  if (!units.length) return;
  units.sort((a, b) => {
    if (Math.abs(a.bounds.y - b.bounds.y) > 30) return a.bounds.y - b.bounds.y;
    return a.bounds.x - b.bounds.x;
  });
  const current = [...state.selection][0];
  const currentId = current ? topLevelId(current) : null;
  let index = units.findIndex((unit) => unit.id === currentId);
  if (index < 0) index = backwards ? 0 : -1;
  const next = backwards
    ? units[(index - 1 + units.length) % units.length]
    : units[(index + 1) % units.length];
  setSelection([next.id]);
  const bounds = selectionBounds();
  if (bounds) {
    const view = visibleWorldRect(40);
    const visible =
      bounds.x >= view.x &&
      bounds.y >= view.y &&
      bounds.x + bounds.w <= view.x + view.w &&
      bounds.y + bounds.h <= view.y + view.h;
    if (!visible) {
      const { w, h } = getViewportSize();
      const zoom = state.camera.zoom;
      setView(
        w / 2 - (bounds.x + bounds.w / 2) * zoom,
        h / 2 - (bounds.y + bounds.h / 2) * zoom,
        zoom,
      );
    }
  }
}
