/* Image crop dialog: drag the crop box or its corner handles, with aspect presets. */

import { openModal, closeModal } from './menus.js';
import { commit } from '../history.js';
import { ic, escapeHtml } from '../lib.js';

const MIN = 0.04;

export function openCropDialog(image) {
  let crop = image.crop
    ? { ...image.crop }
    : { x: 0, y: 0, w: 1, h: 1 };

  openModal({
    title: 'Crop image',
    subtitle: 'Drag the box to move it, or pull a corner to crop.',
    wide: true,
    body: `
      <div class="crop-wrap">
        <div class="crop-stage" id="cropStage">
          <img id="cropImage" src="${escapeHtml(image.src)}" alt="" draggable="false">
          <div class="crop-box" id="cropBox">
            <span class="crop-handle" data-crop-handle="nw"></span>
            <span class="crop-handle" data-crop-handle="ne"></span>
            <span class="crop-handle" data-crop-handle="se"></span>
            <span class="crop-handle" data-crop-handle="sw"></span>
          </div>
        </div>
      </div>
      <div class="crop-ratios">
        <button class="btn btn-secondary btn-sm" data-ratio="free">Free</button>
        <button class="btn btn-secondary btn-sm" data-ratio="1">1:1</button>
        <button class="btn btn-secondary btn-sm" data-ratio="1.3333">4:3</button>
        <button class="btn btn-secondary btn-sm" data-ratio="1.7778">16:9</button>
      </div>`,
    footer: `<button class="btn btn-secondary" data-reset>Reset</button>
      <button class="btn btn-secondary" data-cancel>Cancel</button>
      <button class="btn btn-primary" data-apply>Apply crop</button>`,
    onMount: (root) => {
      const stage = root.querySelector('#cropStage');
      const box = root.querySelector('#cropBox');
      const img = root.querySelector('#cropImage');
      let dragging = null;

      const render = () => {
        box.style.left = `${crop.x * 100}%`;
        box.style.top = `${crop.y * 100}%`;
        box.style.width = `${crop.w * 100}%`;
        box.style.height = `${crop.h * 100}%`;
      };

      const clampCrop = () => {
        crop.w = Math.max(MIN, Math.min(1 - crop.x, crop.w));
        crop.h = Math.max(MIN, Math.min(1 - crop.y, crop.h));
      };

      const stagePoint = (event) => {
        const rect = stage.getBoundingClientRect();
        return {
          x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
          y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
        };
      };

      const onMove = (event) => {
        if (!dragging) return;
        const p = stagePoint(event);
        const dx = p.x - dragging.start.x;
        const dy = p.y - dragging.start.y;
        if (dragging.mode === 'move') {
          crop.x = Math.min(1 - crop.w, Math.max(0, dragging.crop.x + dx));
          crop.y = Math.min(1 - crop.h, Math.max(0, dragging.crop.y + dy));
        } else {
          let x1 = dragging.crop.x;
          let y1 = dragging.crop.y;
          let x2 = dragging.crop.x + dragging.crop.w;
          let y2 = dragging.crop.y + dragging.crop.h;
          if (dragging.mode.includes('w')) x1 = Math.min(x2 - MIN, Math.max(0, x1 + dx));
          if (dragging.mode.includes('e')) x2 = Math.max(x1 + MIN, Math.min(1, x2 + dx));
          if (dragging.mode.includes('n')) y1 = Math.min(y2 - MIN, Math.max(0, y1 + dy));
          if (dragging.mode.includes('s')) y2 = Math.max(y1 + MIN, Math.min(1, y2 + dy));
          crop = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
        }
        render();
      };

      const onUp = () => {
        dragging = null;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };

      const startDrag = (event, mode) => {
        event.preventDefault();
        event.stopPropagation();
        dragging = { mode, start: stagePoint(event), crop: { ...crop } };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      };

      box.addEventListener('pointerdown', (event) => {
        if (event.target.closest('[data-crop-handle]')) return;
        startDrag(event, 'move');
      });
      box.querySelectorAll('[data-crop-handle]').forEach((handle) => {
        handle.addEventListener('pointerdown', (event) => startDrag(event, handle.dataset.cropHandle));
      });

      root.querySelectorAll('[data-ratio]').forEach((button) => {
        button.addEventListener('click', () => {
          const ratio = button.dataset.ratio;
          if (ratio === 'free') return;
          const target = Number(ratio);
          const centerX = crop.x + crop.w / 2;
          const centerY = crop.y + crop.h / 2;
          let width = crop.w;
          let height = width / target;
          if (height > 1) {
            height = 1;
            width = height * target;
          }
          crop.w = Math.min(width, 1);
          crop.h = Math.min(height, 1);
          crop.x = Math.min(1 - crop.w, Math.max(0, centerX - crop.w / 2));
          crop.y = Math.min(1 - crop.h, Math.max(0, centerY - crop.h / 2));
          clampCrop();
          render();
        });
      });

      root.querySelector('[data-reset]')?.addEventListener('click', () => {
        crop = { x: 0, y: 0, w: 1, h: 1 };
        render();
      });
      root.querySelector('[data-cancel]')?.addEventListener('click', closeModal);
      root.querySelector('[data-apply]')?.addEventListener('click', () => {
        image.crop = { ...crop };
        closeModal();
        commit();
      });

      img.addEventListener('load', () => {
        render();
      });
      if (img.complete) render();
    },
  });
}
