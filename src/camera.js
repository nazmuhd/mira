/* Camera: world <-> screen transforms, smooth zooming and fit-to-content. */

import { state } from './state.js';
import { clamp, emit, lerp } from './lib.js';
import { contentBounds, selectionBounds } from './board.js';

export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 4;

let viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
let viewportH = typeof window !== 'undefined' ? window.innerHeight : 800;
let animation = null;

export function setViewportSize(w, h) {
  viewportW = Math.max(1, w);
  viewportH = Math.max(1, h);
}

export function getViewportSize() {
  return { w: viewportW, h: viewportH };
}

export function screenToWorld(sx, sy) {
  const { x, y, zoom } = state.camera;
  return { x: (sx - x) / zoom, y: (sy - y) / zoom };
}

export function worldToScreen(wx, wy) {
  const { x, y, zoom } = state.camera;
  return { x: wx * zoom + x, y: wy * zoom + y };
}

export function visibleWorldRect(padding = 0) {
  const { x, y, zoom } = state.camera;
  return {
    x: (-x - padding) / zoom,
    y: (-y - padding) / zoom,
    w: (viewportW + padding * 2) / zoom,
    h: (viewportH + padding * 2) / zoom,
  };
}

export function stopCameraAnimation() {
  if (animation) {
    cancelAnimationFrame(animation.raf);
    animation = null;
  }
}

export function setView(x, y, zoom, { notify = true } = {}) {
  state.camera.x = x;
  state.camera.y = y;
  state.camera.zoom = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
  if (notify) emit('view');
}

export function panBy(dx, dy) {
  stopCameraAnimation();
  state.camera.x += dx;
  state.camera.y += dy;
  emit('view');
}

export function zoomAt(sx, sy, factor, { animate = false, notify = true } = {}) {
  const targetZoom = clamp(state.camera.zoom * factor, MIN_ZOOM, MAX_ZOOM);
  if (Math.abs(targetZoom - state.camera.zoom) < 0.0001) return;
  const before = screenToWorld(sx, sy);
  const target = {
    x: sx - before.x * targetZoom,
    y: sy - before.y * targetZoom,
    zoom: targetZoom,
  };
  if (animate) {
    animateCameraTo(target);
    return;
  }
  stopCameraAnimation();
  state.camera.x = target.x;
  state.camera.y = target.y;
  state.camera.zoom = target.zoom;
  if (notify) emit('view');
}

export function zoomToPercent(percent, { animate = true } = {}) {
  const zoom = clamp(percent / 100, MIN_ZOOM, MAX_ZOOM);
  const anchor = { x: viewportW / 2, y: viewportH / 2 };
  if (animate) {
    const before = screenToWorld(anchor.x, anchor.y);
    animateCameraTo({
      x: anchor.x - before.x * zoom,
      y: anchor.y - before.y * zoom,
      zoom,
    });
    return;
  }
  const before = screenToWorld(anchor.x, anchor.y);
  setView(anchor.x - before.x * zoom, anchor.y - before.y * zoom, zoom);
}

export function animateCameraTo(target, duration = 260) {
  stopCameraAnimation();
  const start = { ...state.camera };
  const t0 = performance.now();
  const step = (now) => {
    const t = clamp((now - t0) / duration, 0, 1);
    const eased = 1 - Math.pow(1 - t, 3);
    state.camera.x = lerp(start.x, target.x, eased);
    state.camera.y = lerp(start.y, target.y, eased);
    state.camera.zoom = lerp(start.zoom, target.zoom, eased);
    emit('view');
    if (t < 1) {
      animation = { raf: requestAnimationFrame(step) };
    } else {
      animation = null;
    }
  };
  animation = { raf: requestAnimationFrame(step) };
}

/** Computes the usable canvas area (avoiding the top bar / bottom controls). */
function safeArea() {
  const top = 56 + 28;
  const bottom = 84;
  const left = 84;
  const right = 84;
  return {
    left,
    top,
    width: Math.max(200, viewportW - left - right),
    height: Math.max(180, viewportH - top - bottom),
  };
}

export function fitToContent({ animate = true, padding = 0 } = {}) {
  const bounds = contentBounds();
  const area = safeArea();
  if (!bounds) {
    const zoom = 1;
    const target = { x: viewportW / 2, y: (area.top + area.height / 2), zoom };
    if (animate) animateCameraTo(target);
    else setView(target.x, target.y, target.zoom);
    return;
  }
  const b = {
    x: bounds.x - padding,
    y: bounds.y - padding,
    w: bounds.w + padding * 2,
    h: bounds.h + padding * 2,
  };
  const zoom = clamp(
    Math.min(area.width / Math.max(1, b.w), area.height / Math.max(1, b.h), 1.6),
    MIN_ZOOM,
    MAX_ZOOM,
  );
  const centerX = area.left + area.width / 2;
  const centerY = area.top + area.height / 2;
  const target = {
    x: centerX - (b.x + b.w / 2) * zoom,
    y: centerY - (b.y + b.h / 2) * zoom,
    zoom,
  };
  if (animate) animateCameraTo(target);
  else setView(target.x, target.y, target.zoom);
}

export function zoomToSelection({ animate = true } = {}) {
  const bounds = selectionBounds();
  if (!bounds) {
    fitToContent({ animate });
    return;
  }
  const area = safeArea();
  const padding = 90;
  const zoom = clamp(
    Math.min(
      area.width / Math.max(1, bounds.w + padding * 2),
      area.height / Math.max(1, bounds.h + padding * 2),
      2,
    ),
    MIN_ZOOM,
    MAX_ZOOM,
  );
  const centerX = area.left + area.width / 2;
  const centerY = area.top + area.height / 2;
  const target = {
    x: centerX - (bounds.x + bounds.w / 2) * zoom,
    y: centerY - (bounds.y + bounds.h / 2) * zoom,
    zoom,
  };
  if (animate) animateCameraTo(target);
  else setView(target.x, target.y, target.zoom);
}

export function centerOrigin() {
  setView(viewportW / 2, viewportH / 2, 1, { notify: false });
}
