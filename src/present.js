/* Frame presentation mode and frame overview panel. */

import { state, setSelection } from './state.js';
import { renderBoardToCanvas } from './render.js';
import { preloadBoardImages } from './images.js';
import { zoomToSelection } from './camera.js';
import { openModal, closeModal } from './ui/menus.js';
import { toast } from './ui/toast.js';
import { ic, hydrateIcons, escapeHtml } from './lib.js';

let overlay = null;
let onKey = null;
let frames = [];
let index = 0;
const canvasCache = new Map();

export function openFramePanel() {
  frames = state.objects.filter((obj) => obj.type === 'frame' && !obj.hidden);
  if (!frames.length) {
    toast('Create a frame first');
    return;
  }
  const body = `
    <div class="frame-list">
      ${frames
        .map(
          (frame, i) => `
        <div class="frame-row">
          <div class="frame-row-main">
            <span class="frame-row-icon">${ic('scan', 16)}</span>
            <div>
              <div class="frame-row-name">${escapeHtml(frame.name || `Frame ${i + 1}`)}</div>
              <div class="frame-row-meta">${Math.round(frame.w)} × ${Math.round(frame.h)}</div>
            </div>
          </div>
          <div class="frame-row-actions">
            <button class="btn btn-secondary btn-sm" data-frame-go="${frame.id}">Go to</button>
            <button class="btn btn-primary btn-sm" data-frame-present="${frame.id}">Present</button>
          </div>
        </div>`,
        )
        .join('')}
    </div>`;
  openModal({
    title: 'Frames & presentation',
    subtitle: 'Jump to a frame or present it full screen.',
    wide: true,
    body,
    footer: `<button class="btn btn-primary" data-present-all>${ic('play', 15)} Present all frames</button>`,
    onMount: (root) => {
      hydrateIcons(root);
      root.querySelectorAll('[data-frame-go]').forEach((button) => {
        button.addEventListener('click', () => {
          const id = button.dataset.frameGo;
          closeModal();
          setSelection([id]);
          zoomToSelection({ animate: true });
        });
      });
      root.querySelectorAll('[data-frame-present]').forEach((button) => {
        button.addEventListener('click', () => {
          closeModal();
          startPresentation(button.dataset.framePresent);
        });
      });
      root.querySelector('[data-present-all]')?.addEventListener('click', () => {
        closeModal();
        startPresentation();
      });
    },
  });
}

export async function startPresentation(frameId = null) {
  frames = state.objects.filter((obj) => obj.type === 'frame' && !obj.hidden);
  if (!frames.length) {
    toast('Create a frame first');
    return;
  }
  closeOverlay();
  index = Math.max(0, frames.findIndex((frame) => frame.id === frameId));
  await preloadBoardImages();

  overlay = document.createElement('div');
  overlay.className = 'present-overlay';
  overlay.innerHTML = `
    <div class="present-header">
      <div class="present-title" id="presentTitle"></div>
      <div class="present-header-actions">
        <button class="present-icon-btn" data-present-fullscreen data-tip="Full screen" aria-label="Full screen">${ic('maximize-2', 17)}</button>
        <button class="present-icon-btn" data-present-close aria-label="Exit presentation">${ic('x', 19)}</button>
      </div>
    </div>
    <div class="present-stage"><canvas id="presentCanvas"></canvas></div>
    <div class="present-controls">
      <button class="present-nav" data-present-prev aria-label="Previous frame">${ic('chevron-left', 20)}</button>
      <span class="present-counter" id="presentCounter"></span>
      <button class="present-nav" data-present-next aria-label="Next frame">${ic('chevron-right', 20)}</button>
    </div>`;
  document.body.appendChild(overlay);
  hydrateIcons(overlay);

  overlay.querySelector('[data-present-close]')?.addEventListener('click', closeOverlay);
  overlay.querySelector('[data-present-prev]')?.addEventListener('click', () => step(-1));
  overlay.querySelector('[data-present-next]')?.addEventListener('click', () => step(1));
  overlay.querySelector('[data-present-fullscreen]')?.addEventListener('click', () => {
    if (!document.fullscreenElement) overlay?.requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.().catch(() => {});
  });

  onKey = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
      else closeOverlay();
    } else if (event.key === 'ArrowRight' || event.key === 'PageDown') {
      event.preventDefault();
      step(1);
    } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
      event.preventDefault();
      step(-1);
    }
  };
  document.addEventListener('keydown', onKey, true);

  await renderCurrent();
}

function step(delta) {
  if (!frames.length) return;
  index = (index + delta + frames.length) % frames.length;
  renderCurrent();
}

async function renderCurrent() {
  if (!overlay) return;
  const frame = frames[index];
  if (!frame) return;
  const canvas = await getFrameCanvas(frame);
  const stage = overlay.querySelector('.present-stage');
  const old = stage.querySelector('canvas');
  const next = document.createElement('canvas');
  next.id = 'presentCanvas';
  next.width = canvas.width;
  next.height = canvas.height;
  next.getContext('2d').drawImage(canvas, 0, 0);
  if (old) old.replaceWith(next);
  else stage.appendChild(next);
  const title = overlay.querySelector('#presentTitle');
  if (title) title.textContent = frame.name || `Frame ${index + 1}`;
  const counter = overlay.querySelector('#presentCounter');
  if (counter) counter.textContent = `${index + 1} / ${frames.length}`;
}

async function getFrameCanvas(frame) {
  const key = `${frame.id}:${state.revision}:${frame.w}x${frame.h}`;
  if (canvasCache.has(key)) return canvasCache.get(key);
  await preloadBoardImages();
  const canvas = renderBoardToCanvas({
    bounds: { x: frame.x, y: frame.y, w: frame.w, h: frame.h },
    pixelRatio: Math.min(2, window.devicePixelRatio || 1),
    padding: 0,
    background: state.board.bg,
    clipRect: { x: frame.x, y: frame.y, w: frame.w, h: frame.h },
    hideFrames: true,
  });
  canvasCache.set(key, canvas);
  return canvas;
}

function closeOverlay() {
  if (onKey) document.removeEventListener('keydown', onKey, true);
  onKey = null;
  overlay?.remove();
  overlay = null;
}

export function isPresenting() {
  return Boolean(overlay);
}
