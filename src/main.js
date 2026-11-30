import '@fontsource-variable/inter';
import './styles.css';

import { hydrateIcons, on, announce } from './lib.js';
import { state } from './state.js';
import { initRenderer, invalidate, renderStats } from './render.js';
import { loadBoard, startPersistence } from './persist.js';
import { centerOrigin, fitToContent } from './camera.js';
import { initEditing } from './editing.js';
import { initToolbar } from './toolbar.js';
import { initInteractions } from './interactions.js';
import { initIO } from './io.js';
import { initSelectionBar } from './ui/selection-bar.js';
import { initChrome } from './ui/chrome.js';
import { initShortcuts } from './shortcuts.js';
import { initMinimap } from './minimap.js';
import { initLayers } from './layers.js';
import { initExtras } from './extras.js';
import { initSync } from './sync.js';
import { initBoards } from './boards.js';

hydrateIcons(document);

initRenderer(document.getElementById('board'));

const loaded = loadBoard();
if (!loaded.hasView) {
  if (state.objects.length > 0 || state.connectors.length > 0) {
    fitToContent({ animate: false });
  } else {
    centerOrigin();
  }
}

startPersistence();
initEditing();
initToolbar();
initInteractions();
initIO();
initSelectionBar();
initChrome();
initShortcuts();
initMinimap();
initLayers();
initExtras();
initSync();
initBoards();

on('image-load', invalidate);
on('tool', () => announce(`${state.tool} tool selected`));
const canvasEl = document.getElementById('board');
const syncCanvasLabel = () => {
  if (!canvasEl) return;
  const count = state.objects.length;
  const selected = state.selection.size;
  canvasEl.setAttribute(
    'aria-label',
    `Whiteboard canvas. ${count} object${count === 1 ? '' : 's'}${selected ? `, ${selected} selected` : ''}.`,
  );
};
on('change', syncCanvasLabel);
on('selection', () => {
  syncCanvasLabel();
  const count = state.selection.size;
  if (!count) {
    announce('Selection cleared');
    return;
  }
  if (count === 1) {
    const id = [...state.selection][0];
    const obj = state.objects.find((item) => item.id === id);
    const conn = state.connectors.find((item) => item.id === id);
    if (obj) {
      const label = obj.type === 'frame' ? obj.name : String(obj.text || '').trim().slice(0, 70);
      announce(`${obj.type}${label ? `: ${label}` : ''} selected`);
    } else if (conn) {
      announce('Connector selected');
    } else {
      announce('1 object selected');
    }
    return;
  }
  announce(`${count} objects selected`);
});
document.fonts?.ready.then(() => invalidate()).catch(() => {});
syncCanvasLabel();

if (import.meta.env.PROD && 'serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
invalidate();

// Handy for debugging from the console, and for the odd power user.
window.__miro = state;
window.__miroStats = renderStats;
