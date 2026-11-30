/* Minimap: simplified overview with a draggable viewport rectangle. */

import { state, selectedObjects } from './state.js';
import {
  contentBounds,
  objectBounds,
  connectorRoute,
  unionBounds,
} from './board.js';
import { getViewportSize, setView, visibleWorldRect } from './camera.js';
import { on, ic } from './lib.js';
import { activatePanel, deactivatePanel, registerPanel } from './ui/panels.js';

let panel = null;
let canvas = null;
let ctx = null;
let visible = false;
let scheduled = 0;
let map = null;
let dragging = false;

export function initMinimap() {
  const button = document.getElementById('minimapBtn');
  if (!button) return;

  panel = document.createElement('div');
  panel.className = 'minimap';
  panel.hidden = true;
  panel.innerHTML = `
    <div class="minimap-head"><span>Overview</span><button class="layer-act" data-close aria-label="Close minimap">${ic('x', 14)}</button></div>
    <canvas aria-label="Board minimap"></canvas>`;
  document.getElementById('app').appendChild(panel);
  canvas = panel.querySelector('canvas');
  ctx = canvas.getContext('2d');

  const closeMinimap = () => {
    visible = false;
    panel.hidden = true;
    button.classList.remove('is-active');
    deactivatePanel('minimap');
  };
  registerPanel('minimap', closeMinimap);

  button.addEventListener('click', () => {
    if (visible) {
      closeMinimap();
      return;
    }
    activatePanel('minimap');
    visible = true;
    panel.hidden = false;
    button.classList.add('is-active');
    schedule();
  });
  panel.querySelector('[data-close]')?.addEventListener('click', closeMinimap);

  const navigate = (event) => {
    if (!map) return;
    const rect = canvas.getBoundingClientRect();
    const mx = (event.clientX - rect.left) / rect.width;
    const my = (event.clientY - rect.top) / rect.height;
    const wx = map.x + mx * map.w;
    const wy = map.y + my * map.h;
    const vp = getViewportSize();
    setView(vp.w / 2 - wx * state.camera.zoom, vp.h / 2 - wy * state.camera.zoom, state.camera.zoom);
  };

  canvas.addEventListener('pointerdown', (event) => {
    dragging = true;
    navigate(event);
    canvas.setPointerCapture?.(event.pointerId);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    navigate(event);
  });
  const stop = () => {
    dragging = false;
  };
  canvas.addEventListener('pointerup', stop);
  canvas.addEventListener('pointercancel', stop);

  on('view', schedule);
  on('change', schedule);
  on('selection', schedule);
  window.addEventListener('resize', schedule);
}

function schedule() {
  if (!visible || scheduled) return;
  scheduled = requestAnimationFrame(() => {
    scheduled = 0;
    draw();
  });
}

function draw() {
  if (!visible || !ctx) return;
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.max(1, Math.round(rect.width * dpr));
  const height = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = rect.width;
  const H = rect.height;
  const dark = state.settings.theme === 'dark';
  ctx.fillStyle = dark ? '#101016' : '#ececf1';
  ctx.fillRect(0, 0, W, H);

  const content = contentBounds();
  const view = visibleWorldRect();
  const bounds = content ? unionBounds([content, view]) : view;
  if (!bounds) return;
  const pad = 0.08;
  map = {
    x: bounds.x - bounds.w * pad,
    y: bounds.y - bounds.h * pad,
    w: bounds.w * (1 + pad * 2),
    h: bounds.h * (1 + pad * 2),
  };
  const scale = Math.min(W / map.w, H / map.h);
  const offsetX = (W - map.w * scale) / 2;
  const offsetY = (H - map.h * scale) / 2;

  const selected = new Set(selectedObjects().map((obj) => obj.id));

  ctx.save();
  ctx.translate(offsetX, offsetY);
  ctx.scale(scale, scale);
  ctx.translate(-map.x, -map.y);

  for (const obj of state.objects) {
    if (obj.hidden) continue;
    const b = objectBounds(obj);
    if (!b) continue;
    if (obj.type === 'frame') {
      ctx.strokeStyle = dark ? 'rgba(255,255,255,0.2)' : 'rgba(5,0,56,0.2)';
      ctx.lineWidth = 1 / scale;
      ctx.strokeRect(obj.x, obj.y, obj.w, obj.h);
      continue;
    }
    if (obj.type === 'stroke') {
      if (!obj.points.length) continue;
      ctx.strokeStyle = obj.color;
      ctx.lineWidth = Math.max(1 / scale, obj.width);
      ctx.beginPath();
      ctx.moveTo(obj.points[0].x, obj.points[0].y);
      for (let i = 1; i < obj.points.length; i += 1) ctx.lineTo(obj.points[i].x, obj.points[i].y);
      ctx.stroke();
      continue;
    }
    if (obj.type === 'line') {
      ctx.strokeStyle = obj.color;
      ctx.lineWidth = Math.max(1 / scale, obj.width);
      ctx.beginPath();
      ctx.moveTo(obj.x1, obj.y1);
      ctx.lineTo(obj.x2, obj.y2);
      ctx.stroke();
      continue;
    }
    ctx.fillStyle =
      obj.type === 'image'
        ? dark ? '#3a3a48' : '#c9c9d2'
        : obj.type === 'text'
          ? 'transparent'
          : obj.fill || obj.stroke || (dark ? '#4a4a5a' : '#c8c8d0');
    if (obj.type === 'text') {
      ctx.fillStyle = obj.color || '#666';
      ctx.fillRect(obj.x, obj.y, Math.max(2 / scale, obj.w), Math.max(2 / scale, obj.h || 12));
    } else {
      ctx.fillRect(b.x, b.y, Math.max(1 / scale, b.w), Math.max(1 / scale, b.h));
    }
    if (selected.has(obj.id)) {
      ctx.strokeStyle = '#4262FF';
      ctx.lineWidth = 1.4 / scale;
      ctx.strokeRect(b.x, b.y, b.w, b.h);
    }
  }

  for (const conn of state.connectors) {
    const route = connectorRoute(conn);
    if (!route) continue;
    ctx.strokeStyle = conn.color || '#6b6b7b';
    ctx.lineWidth = 1.5 / scale;
    ctx.beginPath();
    if (route.points) {
      ctx.moveTo(route.points[0].x, route.points[0].y);
      for (let i = 1; i < route.points.length; i += 1) ctx.lineTo(route.points[i].x, route.points[i].y);
    } else {
      ctx.moveTo(route.p1.x, route.p1.y);
      ctx.bezierCurveTo(route.c1.x, route.c1.y, route.c2.x, route.c2.y, route.p2.x, route.p2.y);
    }
    ctx.stroke();
  }

  ctx.strokeStyle = '#4262FF';
  ctx.lineWidth = 1.5 / scale;
  ctx.fillStyle = 'rgba(66,98,255,0.08)';
  ctx.fillRect(view.x, view.y, view.w, view.h);
  ctx.strokeRect(view.x, view.y, view.w, view.h);
  ctx.restore();
}
