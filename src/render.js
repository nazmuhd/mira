/* Canvas renderer. The previous implementation kept a 12,000 × 12,000 canvas
   at devicePixelRatio (up to ~2.3 GB of pixels) and re-created every DOM node
   on each mousemove. This renderer instead draws the visible viewport only,
   caches the dot grid, and repaints on demand via requestAnimationFrame. */

import { state, selectedObjects, selectedConnectors, getObject } from './state.js';
import {
  objectBounds,
  selectionBounds,
  getSelectionHandles,
  connectorRoute,
  connectorHandles,
  connectorBounds,
  connectorLabelPoint,
  connectorLabelBox,
  attachPointsFor,
  objectCenter,
  objectCorners,
  supportsRotation,
  getRotationHandle,
  frameLabelRect,
  boundsIntersect,
  inflateBounds,
  pollMetrics,
  mindmapLayout,
  querySpatial,
  resolveTextColor,
  TEXT_PLACEHOLDERS,
} from './board.js';
import { visibleWorldRect, worldToScreen, setViewportSize } from './camera.js';
import {
  fitText,
  layoutText,
  fontFor,
  measureSingleLine,
  clearTextCache,
} from './text-layout.js';
import { layoutRichText, fitRichText, drawRichTextBlock, clearRichTextCache } from './rich-text.js';
import { on, emit, clamp } from './lib.js';
import { getImage } from './images.js';
import { createWebglLayer } from './webgl-layer.js';

const BLUE = '#4262FF';
const FRAME_LINE = '#C9C9D3';

let canvasEl = null;
let ctx = null;
let cssW = 1;
let cssH = 1;
let dpr = 1;
let rafId = 0;
let bgCanvas = null;
let bgKey = '';
let contentCanvas = null;
let contentCtx = null;
let contentDirty = true;
let contentVersion = 0;
let lastObjectsDrawn = 0;
let renderZoom = 1;
let glLayer = null;
let vectorLayer = null;
let vectorLoading = false;
let vectorFailed = false;
let lastVectorKey = '';
let lastVectorDrawn = 0;
let lastUseVector = null;
let renderLod = { dense: false, veryDense: false, textMinZoom: 0.22 };

export const renderStats = {
  draws: 0,
  lastMs: 0,
  totalMs: 0,
  // Text/graphics counters, useful for profiling heavy boards.
  objectsDrawn: 0,
  contentRenders: 0,
  webgl: false,
  vector: false,
  vectorActive: false,
  visibleCount: 0,
  textMinZoom: 0.22,
};

/* -------------------------------------------------------------------------- */
/* Bootstrap                                                                  */
/* -------------------------------------------------------------------------- */

export function initRenderer(canvas) {
  canvasEl = canvas;
  glLayer = createWebglLayer(document.getElementById('boardGl'));
  ctx = canvas.getContext('2d', { alpha: Boolean(glLayer) });
  renderStats.webgl = Boolean(glLayer);

  resize();
  window.addEventListener('resize', resize);
  window.visualViewport?.addEventListener('resize', resize);

  for (const event of ['change', 'selection', 'view', 'image-load', 'editing']) {
    on(event, () => {
      contentDirty = true;
      schedule();
    });
  }
  on('tool', schedule);

  document.fonts?.ready
    .then(() => {
      clearTextCache();
      clearRichTextCache();
      contentDirty = true;
      schedule();
    })
    .catch(() => {});

  schedule();
}

function resize() {
  if (!canvasEl) return;
  const rect = canvasEl.getBoundingClientRect();
  const w = Math.max(1, Math.round(rect.width));
  const h = Math.max(1, Math.round(rect.height));
  const ratio = clamp(window.devicePixelRatio || 1, 1, 2);

  setViewportSize(w, h);

  if (w === cssW && h === cssH && ratio === dpr && canvasEl.width > 0) return;

  cssW = w;
  cssH = h;
  dpr = ratio;
  canvasEl.width = Math.round(w * ratio);
  canvasEl.height = Math.round(h * ratio);
  bgKey = '';
  contentDirty = true;
  schedule();
}

export function invalidate() {
  schedule();
}

export function markContentDirty() {
  contentDirty = true;
}

function schedule() {
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    draw();
    emit('frame');
  });
}

/* -------------------------------------------------------------------------- */
/* Optional WebGL vector renderer                                             */
/* -------------------------------------------------------------------------- */

export function ensureVectorRenderer() {
  if (vectorLayer || vectorLoading || vectorFailed) return;
  const canvas = document.getElementById('boardVector');
  if (!canvas) return;
  vectorLoading = true;
  import('./vector-render.js')
    .then(({ createVectorLayer }) => createVectorLayer(canvas, {
      paintObject: (g, obj, zoom) => {
        const previous = renderZoom;
        renderZoom = zoom;
        g.save();
        drawObject(g, obj, { forExport: true });
        g.restore();
        renderZoom = previous;
      },
    }))
    .then((layer) => {
      vectorLayer = layer;
      renderStats.vector = Boolean(layer);
      lastVectorKey = '';
      markContentDirty();
      invalidate();
    })
    .catch((error) => {
      console.warn('[vector] renderer unavailable', error);
      vectorFailed = true;
      state.settings.vectorRenderer = false;
      markContentDirty();
      invalidate();
    })
    .finally(() => {
      vectorLoading = false;
    });
}

/* -------------------------------------------------------------------------- */
/* Main draw                                                                  */
/* -------------------------------------------------------------------------- */

function draw() {
  if (!ctx) return;
  if (canvasEl.width === 0 || canvasEl.height === 0) return;
  const started = performance.now();
  renderZoom = state.camera.zoom;
  if (state.settings.vectorRenderer) ensureVectorRenderer();

  const cull = inflateBounds(visibleWorldRect(), 120 / state.camera.zoom);
  let visibleCount = 0;
  try {
    visibleCount = querySpatial(cull.x, cull.y, cull.w, cull.h).length;
  } catch {
    visibleCount = 0;
  }
  renderLod = {
    dense: visibleCount > 700,
    veryDense: visibleCount > 1800,
    textMinZoom: visibleCount > 3000 ? 1.4 : visibleCount > 1800 ? 0.9 : visibleCount > 900 ? 0.45 : 0.22,
  };

  const useVector = Boolean(
    state.settings.vectorRenderer
    && glLayer
    && vectorLayer
    && visibleCount <= 1000,
  );
  if (lastUseVector !== null && lastUseVector !== useVector) contentDirty = true;
  lastUseVector = useVector;
  renderStats.visibleCount = visibleCount;
  renderStats.vectorActive = useVector;
  renderStats.textMinZoom = renderLod.textMinZoom;
  const vectorCanvas = document.getElementById('boardVector');
  if (vectorCanvas) vectorCanvas.style.display = useVector ? 'block' : 'none';

  const bg = glLayer ? null : ensureBackground();
  if (!glLayer && bg) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(bg, 0, 0);
  }

  if (
    !contentCanvas ||
    contentCanvas.width !== canvasEl.width ||
    contentCanvas.height !== canvasEl.height
  ) {
    contentCanvas = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(canvasEl.width, canvasEl.height)
      : document.createElement('canvas');
    contentCanvas.width = canvasEl.width;
    contentCanvas.height = canvasEl.height;
    contentCtx = contentCanvas.getContext('2d');
    contentDirty = true;
  }

  if (contentDirty) {
    const c = contentCtx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, contentCanvas.width, contentCanvas.height);
    if (!useVector) {
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.save();
      c.translate(state.camera.x, state.camera.y);
      c.scale(state.camera.zoom, state.camera.zoom);
      renderStats.objectsDrawn = 0;
      drawBoardContent(c, { cull });
      lastObjectsDrawn = renderStats.objectsDrawn;
      c.restore();
    }
    contentDirty = false;
    contentVersion += 1;
    renderStats.contentRenders += 1;
  } else if (!useVector) {
    renderStats.objectsDrawn = lastObjectsDrawn;
  }

  if (glLayer) {
    glLayer.draw(contentCanvas, backgroundSpec(), String(contentVersion));
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
  } else {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(contentCanvas, 0, 0);
  }

  if (useVector) {
    const selectionKey = [...state.selection].sort().join(',');
    const vectorKey = [
      contentVersion,
      Math.round(state.camera.x),
      Math.round(state.camera.y),
      Math.round(state.camera.zoom * 1000),
      selectionKey,
      state.editingId || '',
      state.settings.theme,
      state.settings.clipFrames ? 1 : 0,
      state.settings.contrast ? 1 : 0,
    ].join('|');
    if (vectorKey !== lastVectorKey) {
      try {
        const cull = inflateBounds(visibleWorldRect(), 120 / state.camera.zoom);
        lastVectorDrawn = vectorLayer.draw({
          width: cssW,
          height: cssH,
          dpr,
          zoom: state.camera.zoom,
          camera: state.camera,
          cull,
          textMinZoom: renderLod.textMinZoom,
        }) || 0;
        lastVectorKey = vectorKey;
        // Pixi can need one extra frame to composite newly (re)built display
        // objects; the second pass hits the cache and has no rebuilds.
        if (vectorLayer.needsSecondPass) schedule();
      } catch (error) {
        console.warn('[vector] draw failed, falling back', error);
        state.settings.vectorRenderer = false;
        markContentDirty();
        invalidate();
      }
    }
    renderStats.objectsDrawn = lastVectorDrawn;
  } else if (renderStats.vector) {
    // Nothing to do: the vector canvas is hidden below, which is cheaper than
    // trying to clear a canvas that owns a WebGL context.
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.save();
  ctx.translate(state.camera.x, state.camera.y);
  ctx.scale(state.camera.zoom, state.camera.zoom);
  if (state.connectDraft) drawConnectDraft(ctx);
  ctx.restore();
  drawOverlays(ctx);

  renderStats.draws += 1;
  renderStats.lastMs = performance.now() - started;
  renderStats.totalMs += renderStats.lastMs;
}

const DEFAULT_BG_COLOR = [0.957, 0.957, 0.965];

function parseCssColor(value, fallback = DEFAULT_BG_COLOR) {
  const text = String(value || '').trim();
  let match = text.match(/^#([0-9a-f]{3,8})$/i);
  if (match) {
    let hex = match[1];
    if (hex.length === 3) hex = hex.split('').map((ch) => ch + ch).join('');
    if (hex.length === 6 || hex.length === 8) {
      return [
        parseInt(hex.slice(0, 2), 16) / 255,
        parseInt(hex.slice(2, 4), 16) / 255,
        parseInt(hex.slice(4, 6), 16) / 255,
      ];
    }
  }
  match = text.match(/^rgba?\(([^)]+)\)$/i);
  if (match) {
    const parts = match[1].split(',').map((part) => parseFloat(part));
    if (parts.length >= 3 && parts.slice(0, 3).every((n) => Number.isFinite(n))) {
      return [parts[0] / 255, parts[1] / 255, parts[2] / 255];
    }
  }
  return fallback;
}

function mixColor(base, ink, alpha) {
  return [0, 1, 2].map((i) => base[i] + (ink[i] - base[i]) * alpha);
}

/** Uniform payload for the procedural WebGL grid. */
function backgroundSpec() {
  const bg = parseCssColor(state.board.bg);
  const spec = { color: bg, grid: bg, style: 0, spacing: [24, 24], offset: [0, 0], dot: 1 };
  if (!state.settings.grid || state.settings.bgStyle === 'plain') return spec;

  const dark = state.settings.theme === 'dark';
  const zoom = state.camera.zoom;
  let step = 24 * zoom;
  while (step < 18) step *= 2;
  while (step > 72) step /= 2;
  const ox = ((state.camera.x % step) + step) % step;
  const oy = ((state.camera.y % step) + step) % step;
  const lines = state.settings.bgStyle === 'lines';
  const ink = dark ? [1, 1, 1] : [5 / 255, 0, 56 / 255];

  spec.style = lines ? 2 : 1;
  spec.spacing = [step * dpr, step * dpr];
  spec.offset = [ox * dpr, oy * dpr];
  spec.grid = mixColor(bg, ink, lines ? 0.06 : 0.08);
  spec.dot = Math.max(1, 0.9 * dpr);
  return spec;
}

function ensureBackground() {
  const key = `${cssW}|${cssH}|${dpr}|${state.board.bg}|${state.camera.x}|${state.camera.y}|${state.camera.zoom}|${state.settings.grid}|${state.settings.bgStyle}|${state.settings.theme}`;
  if (bgKey === key && bgCanvas) return bgCanvas;

  bgKey = key;
  if (!bgCanvas) bgCanvas = document.createElement('canvas');
  if (bgCanvas.width !== canvasEl.width) bgCanvas.width = canvasEl.width;
  if (bgCanvas.height !== canvasEl.height) bgCanvas.height = canvasEl.height;

  const b = bgCanvas.getContext('2d');
  b.setTransform(dpr, 0, 0, dpr, 0, 0);
  b.fillStyle = state.board.bg;
  b.fillRect(0, 0, cssW, cssH);

  if (state.settings.grid && state.settings.bgStyle !== 'plain') {
    const dark = state.settings.theme === 'dark';
    const zoom = state.camera.zoom;
    let step = 24 * zoom;
    while (step < 18) step *= 2;
    while (step > 72) step /= 2;
    const ox = ((state.camera.x % step) + step) % step;
    const oy = ((state.camera.y % step) + step) % step;
    if (state.settings.bgStyle === 'lines') {
      b.strokeStyle = dark ? 'rgba(255, 255, 255, 0.055)' : 'rgba(5, 0, 56, 0.055)';
      b.lineWidth = 1;
      b.beginPath();
      for (let x = ox; x < cssW; x += step) {
        b.moveTo(Math.round(x) + 0.5, 0);
        b.lineTo(Math.round(x) + 0.5, cssH);
      }
      for (let y = oy; y < cssH; y += step) {
        b.moveTo(0, Math.round(y) + 0.5);
        b.lineTo(cssW, Math.round(y) + 0.5);
      }
      b.stroke();
    } else {
      const size = zoom < 0.45 ? 1 : 1.25;
      b.fillStyle = dark ? 'rgba(255, 255, 255, 0.075)' : 'rgba(5, 0, 56, 0.075)';
      for (let x = ox; x < cssW; x += step) {
        for (let y = oy; y < cssH; y += step) {
          b.fillRect(x, y, size, size);
        }
      }
    }
  }
  return bgCanvas;
}

/* -------------------------------------------------------------------------- */
/* Board content                                                              */
/* -------------------------------------------------------------------------- */

function drawBoardContent(g, { cull = null, forExport = false, hideFrames = false } = {}) {
  const visible = (b) => !cull || boundsIntersect(inflateBounds(b, 4), cull);
  const clipFrames = Boolean(state.settings.clipFrames);
  const frames = state.objects.filter((obj) => obj.type === 'frame' && !obj.hidden);
  const sortedFrames = hideFrames ? frames : frames.sort((a, b) => frameDepth(a) - frameDepth(b));

  if (!hideFrames) {
    for (const obj of sortedFrames) {
      if (!visible(objectBounds(obj))) continue;
      const parent = clipFrames && obj.frameId ? getObject(obj.frameId) : null;
      if (parent) {
        g.save();
        clipToFrameChain(g, parent);
        drawFrameMaybeRotated(g, obj);
        g.restore();
      } else {
        drawFrameMaybeRotated(g, obj);
      }
    }
  }

  for (const obj of state.objects) {
    if (obj.type === 'frame' || obj.hidden) continue;
    if (forExport && obj.type === 'comment') continue;
    if (!visible(objectBounds(obj))) continue;
    const render = () => {
      drawObject(g, obj, { forExport });
      renderStats.objectsDrawn += 1;
    };
    const parent = clipFrames && obj.frameId ? getObject(obj.frameId) : null;
    if (parent) {
      g.save();
      clipToFrameChain(g, parent);
      render();
      g.restore();
    } else {
      render();
    }
  }

  for (const conn of state.connectors) {
    const route = connectorRoute(conn);
    if (!route) continue;
    if (cull && !boundsIntersect(inflateBounds(connectorBounds(route), 8), cull)) continue;
    drawConnector(g, conn, route);
  }

  if (!hideFrames) {
    for (const obj of sortedFrames) {
      if (visible(objectBounds(obj))) drawFrameLabelMaybeRotated(g, obj, forExport);
    }
  }
}

function frameDepth(frame) {
  let depth = 0;
  let current = frame;
  const seen = new Set();
  while (current?.frameId) {
    if (seen.has(current.frameId)) break;
    seen.add(current.frameId);
    current = getObject(current.frameId);
    if (!current || current.type !== 'frame') break;
    depth += 1;
  }
  return depth;
}

function clipToFrameChain(g, frame) {
  let current = frame;
  const seen = new Set();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    g.save();
    if (current.rotation) {
      const cx = current.x + current.w / 2;
      const cy = current.y + current.h / 2;
      g.translate(cx, cy);
      g.rotate((current.rotation * Math.PI) / 180);
      g.translate(-cx, -cy);
    }
    g.beginPath();
    g.rect(current.x, current.y, current.w, current.h);
    g.clip();
    g.restore();
    current = current.frameId ? getObject(current.frameId) : null;
  }
}

function drawFrameMaybeRotated(g, frame) {
  if (!frame.rotation) {
    drawFrame(g, frame);
    return;
  }
  const cx = frame.x + frame.w / 2;
  const cy = frame.y + frame.h / 2;
  g.save();
  g.translate(cx, cy);
  g.rotate((frame.rotation * Math.PI) / 180);
  g.translate(-cx, -cy);
  drawFrame(g, frame);
  g.restore();
}

function drawFrameLabelMaybeRotated(g, frame, forExport) {
  if (!frame.rotation) {
    drawFrameLabel(g, frame, forExport);
    return;
  }
  const cx = frame.x + frame.w / 2;
  const cy = frame.y + frame.h / 2;
  g.save();
  g.translate(cx, cy);
  g.rotate((frame.rotation * Math.PI) / 180);
  g.translate(-cx, -cy);
  drawFrameLabel(g, frame, forExport);
  g.restore();
}

function roundRect(g, x, y, w, h, r) {
  const rr = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  g.beginPath();
  if (typeof g.roundRect === 'function') {
    g.roundRect(x, y, w, h, rr);
  } else {
    g.moveTo(x + rr, y);
    g.arcTo(x + w, y, x + w, y + h, rr);
    g.arcTo(x + w, y + h, x, y + h, rr);
    g.arcTo(x, y + h, x, y, rr);
    g.arcTo(x, y, x + w, y, rr);
    g.closePath();
  }
}

function drawFrame(g, frame) {
  const dark = state.settings.theme === 'dark';
  g.save();
  if (frame.fill && frame.fill !== 'transparent' && frame.fill !== 'none') {
    g.fillStyle = frame.fill;
    g.fillRect(frame.x, frame.y, frame.w, frame.h);
  }
  g.strokeStyle = dark ? '#3a3a48' : FRAME_LINE;
  g.lineWidth = 1 / renderZoom;
  g.strokeRect(frame.x, frame.y, frame.w, frame.h);
  // tiny corner ticks, like a real frame
  g.strokeStyle = dark ? '#565668' : '#B9B9C4';
  g.lineWidth = 1.5 / renderZoom;
  const t = 7;
  const corners = [
    [frame.x, frame.y, 1, 1],
    [frame.x + frame.w, frame.y, -1, 1],
    [frame.x, frame.y + frame.h, 1, -1],
    [frame.x + frame.w, frame.y + frame.h, -1, -1],
  ];
  g.beginPath();
  for (const [x, y, sx, sy] of corners) {
    g.moveTo(x + sx * t, y);
    g.lineTo(x, y);
    g.lineTo(x, y + sy * t);
  }
  g.stroke();
  g.restore();
}

function drawFrameLabel(g, frame, forExport) {
  if (state.editingId === frame.id) return;
  if (!forExport && state.camera.zoom < 0.28) return;
  const zoom = forExport ? 1 : state.camera.zoom;
  const dark = state.settings.theme === 'dark';
  const r = frameLabelRect(frame);
  const selected = state.selection.has(frame.id);
  g.save();
  g.fillStyle = selected
    ? dark ? '#232a4d' : '#EEF1FF'
    : dark ? 'rgba(28, 28, 36, 0.94)' : 'rgba(255,255,255,0.94)';
  g.strokeStyle = selected ? BLUE : dark ? '#3a3a48' : '#E1E1E8';
  g.lineWidth = 1 / zoom;
  roundRect(g, r.x, r.y, r.w, r.h, 4);
  g.fill();
  g.stroke();
  g.fillStyle = selected ? (dark ? '#9db0ff' : BLUE) : dark ? '#b9b9c8' : '#5B5B6B';
  g.font = fontFor({ fontSize: 12, bold: true });
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  g.fillText(frame.name || 'Frame', r.x + 9, r.y + r.h / 2 + 0.5);
  g.restore();
}

function drawObject(g, obj, { forExport = false } = {}) {
  if (obj.hidden) return;
  if (supportsRotation(obj) && obj.rotation) {
    const c = objectCenter(obj);
    g.save();
    g.translate(c.x, c.y);
    g.rotate((obj.rotation * Math.PI) / 180);
    g.translate(-c.x, -c.y);
    drawObjectLocal(g, obj, forExport);
    g.restore();
    return;
  }
  drawObjectLocal(g, obj, forExport);
}

function drawObjectLocal(g, obj, forExport) {
  switch (obj.type) {
    case 'sticky':
      drawSticky(g, obj, forExport);
      break;
    case 'text':
      drawTextObject(g, obj, forExport);
      break;
    case 'shape':
      drawShape(g, obj, forExport);
      break;
    case 'line':
      drawLineObject(g, obj);
      break;
    case 'image':
      drawImageObject(g, obj);
      break;
    case 'stroke':
      drawStroke(g, obj);
      break;
    case 'comment':
      drawCommentPin(g, obj);
      break;
    case 'sticker':
      drawSticker(g, obj);
      break;
    case 'embed':
      drawEmbed(g, obj);
      break;
    case 'table':
      drawTable(g, obj);
      break;
    case 'poll':
      drawPoll(g, obj);
      break;
    case 'kanban':
      drawKanban(g, obj);
      break;
    case 'card':
      drawCard(g, obj);
      break;
    case 'mindmap':
      drawMindmap(g, obj);
      break;
    case 'file':
      drawFileAttachment(g, obj);
      break;
    default:
      break;
  }
}

function drawCommentPin(g, comment) {
  const cx = comment.x + comment.w / 2;
  const cy = comment.y + comment.h / 2;
  const radius = Math.min(comment.w, comment.h) / 2;
  const dark = state.settings.theme === 'dark';
  g.save();
  g.shadowColor = 'rgba(5, 0, 56, 0.3)';
  g.shadowBlur = 8;
  g.shadowOffsetY = 2;
  g.beginPath();
  g.arc(cx, cy, radius, 0, Math.PI * 2);
  g.fillStyle = comment.resolved ? '#22c55e' : '#4262FF';
  g.fill();
  g.shadowColor = 'transparent';
  g.lineWidth = 2 / renderZoom;
  g.strokeStyle = dark ? '#1b1b23' : '#fff';
  g.stroke();

  g.strokeStyle = '#fff';
  g.lineWidth = 1.6;
  g.lineCap = 'round';
  if (comment.resolved) {
    g.beginPath();
    g.moveTo(cx - 4, cy);
    g.lineTo(cx - 1, cy + 3);
    g.lineTo(cx + 5, cy - 4);
    g.stroke();
  } else {
    for (let i = -1; i <= 1; i += 1) {
      g.beginPath();
      g.moveTo(cx - 5, cy + i * 3.5);
      g.lineTo(cx + 5, cy + i * 3.5);
      g.stroke();
    }
  }
  if (comment.replies && comment.replies.length) {
    const bx = comment.x + comment.w - 3;
    const by = comment.y + 1;
    g.beginPath();
    g.arc(bx, by, 6, 0, Math.PI * 2);
    g.fillStyle = dark ? '#fff' : '#050038';
    g.fill();
    g.fillStyle = dark ? '#050038' : '#fff';
    g.font = fontFor({ fontSize: 8, bold: true });
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(String(comment.replies.length), bx, by + 0.5);
  }
  g.restore();
}

function drawSticker(g, sticker) {
  g.save();
  g.shadowColor = 'rgba(5, 0, 56, 0.18)';
  g.shadowBlur = 8;
  g.shadowOffsetY = 3;
  g.font = `${Math.min(sticker.w, sticker.h) * 0.72}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = '#000';
  g.fillText(sticker.emoji, sticker.x + sticker.w / 2, sticker.y + sticker.h / 2);
  g.restore();
}

function drawTable(g, table) {
  const dark = state.settings.theme === 'dark';
  const fill = dark && table.fill === '#FFFFFF' ? '#202029' : table.fill || '#FFFFFF';
  const headerFill = dark && table.headerFill === '#EEF4FF' ? '#232a4d' : table.headerFill || '#EEF4FF';
  const stroke = dark && table.stroke === '#D9D9E0' ? '#3a3a48' : table.stroke || '#D9D9E0';
  const textColor = dark && table.textColor === '#1A1A1A' ? '#f1f1f7' : table.textColor || '#1A1A1A';
  const rows = Math.max(1, table.rows || 1);
  const cols = Math.max(1, table.cols || 1);
  const padX = 8;
  const padY = 6;
  const weights = Array.from({ length: cols }, (_, c) =>
    Math.max(0.4, Number(table.colWidths?.[c]) || 1),
  );
  const totalWeight = weights.reduce((sum, value) => sum + value, 0);
  const xs = [table.x];
  for (let c = 0; c < cols; c += 1) {
    xs.push(xs[c] + (table.w * weights[c]) / totalWeight);
  }
  const cellH = table.h / rows;
  const ys = Array.from({ length: rows + 1 }, (_, r) => table.y + r * cellH);
  const merges = (table.merges || []).filter(
    (merge) =>
      merge &&
      merge.r >= 0 &&
      merge.c >= 0 &&
      merge.r + merge.rowSpan <= rows &&
      merge.c + merge.colSpan <= cols,
  );
  const covered = new Set();
  for (const merge of merges) {
    for (let r = merge.r; r < merge.r + merge.rowSpan; r += 1) {
      for (let c = merge.c; c < merge.c + merge.colSpan; c += 1) {
        if (r !== merge.r || c !== merge.c) covered.add(`${r}:${c}`);
      }
    }
  }

  g.save();
  roundRect(g, table.x, table.y, table.w, table.h, 4);
  g.clip();

  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      if (covered.has(`${r}:${c}`)) continue;
      g.fillStyle = table.header && r === 0 ? headerFill : fill;
      g.fillRect(xs[c], ys[r], xs[c + 1] - xs[c] + 0.5, cellH + 0.5);
      if (table.striped && r > 0 && r % 2 === 0) {
        g.fillStyle = dark ? 'rgba(255,255,255,0.035)' : 'rgba(5,0,56,0.035)';
        g.fillRect(xs[c], ys[r], xs[c + 1] - xs[c] + 0.5, cellH + 0.5);
      }
    }
  }

  g.strokeStyle = stroke;
  g.lineWidth = 1 / renderZoom;
  g.beginPath();
  for (let c = 1; c < cols; c += 1) {
    g.moveTo(xs[c], table.y);
    g.lineTo(xs[c], table.y + table.h);
  }
  for (let r = 1; r < rows; r += 1) {
    g.moveTo(table.x, ys[r]);
    g.lineTo(table.x + table.w, ys[r]);
  }
  g.stroke();

  const drawCell = (x, y, width, height, value, bold, align) => {
    if (state.inlineEditId === table.id) return;
    const boxW = Math.max(8, width - padX * 2);
    const boxH = Math.max(8, height - padY * 2);
    const fit = fitText(value, boxW, boxH, {
      fontSize: table.fontSize || 14,
      bold,
      family: 'sans',
    });
    g.fillStyle = textColor;
    g.font = fontFor({ fontSize: fit.fontSize, bold, family: 'sans' });
    g.save();
    g.beginPath();
    g.rect(x + padX, y + padY, boxW, boxH);
    g.clip();
    drawTextBlock(g, fit, { x: x + padX, y: y + padY, w: boxW, h: boxH }, {
      align,
      valign: 'middle',
    });
    g.restore();
  };

  for (const merge of merges) {
    const x = xs[merge.c];
    const y = ys[merge.r];
    const width = xs[merge.c + merge.colSpan] - x;
    const height = ys[merge.r + merge.rowSpan] - y;
    g.fillStyle = table.header && merge.r === 0 ? headerFill : fill;
    g.fillRect(x, y, width, height);
    g.strokeStyle = stroke;
    g.lineWidth = 1 / renderZoom;
    g.strokeRect(x + 0.5 / renderZoom, y + 0.5 / renderZoom, width - 1 / renderZoom, height - 1 / renderZoom);
    const value = String(table.cells?.[merge.r]?.[merge.c] ?? '');
    if (value) {
      drawCell(
        x,
        y,
        width,
        height,
        value,
        Boolean(table.header && merge.r === 0 && table.headerBold !== false),
        table.header && merge.r === 0 ? 'center' : table.align || 'left',
      );
    }
  }

  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      if (covered.has(`${r}:${c}`)) continue;
      const value = String(table.cells?.[r]?.[c] ?? '');
      if (!value) continue;
      drawCell(
        xs[c],
        ys[r],
        xs[c + 1] - xs[c],
        cellH,
        value,
        Boolean(table.header && r === 0 && table.headerBold !== false),
        table.header && r === 0 ? 'center' : table.align || 'left',
      );
    }
  }
  g.restore();

  g.strokeStyle = stroke;
  g.lineWidth = 1.2 / renderZoom;
  roundRect(g, table.x, table.y, table.w, table.h, 4);
  g.stroke();
}

function drawPoll(g, poll) {
  const dark = state.settings.theme === 'dark';
  const fill = dark ? '#202029' : poll.fill || '#FFFFFF';
  const textColor = dark ? '#f1f1f7' : poll.textColor || '#1A1A1A';
  const accent = poll.accent || '#4262FF';
  const { pad, titleBox, optionsTop, rowH, gap } = pollMetrics(poll);
  const options = poll.options || [];
  const maxVotes = Math.max(1, ...options.map((option) => Math.max(0, option.votes || 0)));

  g.save();
  g.fillStyle = 'rgba(5, 0, 56, 0.10)';
  roundRect(g, poll.x, poll.y + 4, poll.w, poll.h, 12);
  g.fill();
  g.fillStyle = fill;
  g.strokeStyle = dark ? '#3a3a48' : '#E1E1E8';
  g.lineWidth = 1 / renderZoom;
  roundRect(g, poll.x, poll.y, poll.w, poll.h, 12);
  g.fill();
  g.stroke();

  const titleFit = fitText(poll.question || 'Poll', titleBox.w, titleBox.h, {
    fontSize: 18,
    bold: true,
    family: 'sans',
  });
  g.save();
  g.beginPath();
  g.rect(titleBox.x, titleBox.y, titleBox.w, titleBox.h);
  g.clip();
  g.fillStyle = textColor;
  g.font = fontFor({ fontSize: titleFit.fontSize, bold: true, family: 'sans' });
  drawTextBlock(g, titleFit, titleBox, { align: 'left', valign: 'top' });
  g.restore();

  const rowX = poll.x + pad;
  const rowW = Math.max(40, poll.w - pad * 2);
  for (let i = 0; i < options.length; i += 1) {
    const option = options[i];
    const top = optionsTop + i * (rowH + gap);
    if (top + rowH > poll.y + poll.h - 8) break;
    g.fillStyle = dark ? 'rgba(255, 255, 255, 0.075)' : 'rgba(5, 0, 56, 0.055)';
    roundRect(g, rowX, top, rowW, rowH, 7);
    g.fill();

    const votes = Math.max(0, option.votes || 0);
    if (votes > 0) {
      const width = Math.max(6, (rowW * votes) / maxVotes);
      g.save();
      g.globalAlpha = 0.22;
      g.fillStyle = accent;
      roundRect(g, rowX, top, width, rowH, 7);
      g.fill();
      g.restore();
    }

    if (poll.myVote === i) {
      g.strokeStyle = accent;
      g.lineWidth = 2 / renderZoom;
      roundRect(g, rowX, top, rowW, rowH, 7);
      g.stroke();
    }

    const textW = Math.max(20, rowW - 70);
    const fit = fitText(option.text || `Option ${i + 1}`, textW, rowH - 8, {
      fontSize: 13,
      family: 'sans',
    });
    g.fillStyle = textColor;
    g.font = fontFor({ fontSize: fit.fontSize, family: 'sans' });
    g.save();
    g.beginPath();
    g.rect(rowX + 12, top + 4, textW, rowH - 8);
    g.clip();
    drawTextBlock(
      g,
      fit,
      { x: rowX + 12, y: top + 4, w: textW, h: rowH - 8 },
      { align: 'left', valign: 'middle' },
    );
    g.restore();

    g.fillStyle = poll.myVote === i ? accent : dark ? '#c9c9d8' : '#5B5B6B';
    g.font = fontFor({ fontSize: 12, bold: true, family: 'sans' });
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    g.fillText(String(votes), rowX + rowW - 12, top + rowH / 2);
    g.textAlign = 'left';
  }
  g.restore();
}

function drawKanban(g, board) {
  const dark = state.settings.theme === 'dark';
  const fill = dark ? '#1b1b23' : board.fill || '#F4F5F9';
  const columnFill = dark ? '#23232d' : board.columnFill || '#FFFFFF';
  const cardFill = dark ? '#2b2b37' : board.cardFill || '#FFFFFF';
  const textColor = dark ? '#f1f1f7' : board.textColor || '#1A1A1A';
  const accent = board.accent || '#4262FF';
  const columns = board.columns || [];
  const count = Math.max(1, columns.length);
  const pad = 16;
  const gap = 12;
  const colW = Math.max(80, (board.w - pad * 2 - gap * (count - 1)) / count);
  const top = board.y + pad;

  g.save();
  g.fillStyle = 'rgba(5, 0, 56, 0.10)';
  roundRect(g, board.x, board.y + 4, board.w, board.h, 12);
  g.fill();
  g.fillStyle = fill;
  g.strokeStyle = dark ? '#3a3a48' : '#E1E1E8';
  g.lineWidth = 1 / renderZoom;
  roundRect(g, board.x, board.y, board.w, board.h, 12);
  g.fill();
  g.stroke();

  for (let ci = 0; ci < columns.length; ci += 1) {
    const column = columns[ci];
    const x = board.x + pad + ci * (colW + gap);
    const columnRect = { x, y: top, w: colW, h: board.h - pad * 2 };
    g.fillStyle = columnFill;
    roundRect(g, columnRect.x, columnRect.y, columnRect.w, columnRect.h, 8);
    g.fill();

    const title = column.title || `Column ${ci + 1}`;
    const titleFit = fitText(title, colW - 50, 24, { fontSize: 13, bold: true, family: 'sans' });
    g.fillStyle = textColor;
    g.font = fontFor({ fontSize: titleFit.fontSize, bold: true, family: 'sans' });
    g.save();
    g.beginPath();
    g.rect(x + 10, top + 8, colW - 50, 24);
    g.clip();
    drawTextBlock(g, titleFit, { x: x + 10, y: top + 8, w: colW - 50, h: 24 }, {
      align: 'left',
      valign: 'middle',
    });
    g.restore();

    const cards = column.cards || [];
    g.fillStyle = dark ? '#9a9ab0' : '#8A8A99';
    g.font = fontFor({ fontSize: 10, bold: true, family: 'sans' });
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    g.fillText(String(cards.length), x + colW - 10, top + 20);
    g.textAlign = 'left';

    const cardX = x + 6;
    const cardW = colW - 12;
    const cardH = 48;
    let cardY = top + 42;
    let visible = 0;
    for (const card of cards) {
      if (cardY + cardH > top + columnRect.h - 10) break;
      g.fillStyle = cardFill;
      g.strokeStyle = dark ? '#3a3a48' : '#E4E4EC';
      g.lineWidth = 1 / renderZoom;
      roundRect(g, cardX, cardY, cardW, cardH, 6);
      g.fill();
      g.stroke();
      const value = String(card.text || '');
      if (value) {
        const cardFont = fitText(value, cardW - 16, cardH - 12, { fontSize: 11, family: 'sans' });
        g.fillStyle = textColor;
        g.font = fontFor({ fontSize: cardFont.fontSize, family: 'sans' });
        g.save();
        g.beginPath();
        g.rect(cardX + 8, cardY + 6, cardW - 16, cardH - 12);
        g.clip();
        drawTextBlock(g, cardFont, { x: cardX + 8, y: cardY + 6, w: cardW - 16, h: cardH - 12 }, {
          align: 'left',
          valign: 'middle',
        });
        g.restore();
      }
      cardY += cardH + 8;
      visible += 1;
    }
    if (visible < cards.length) {
      g.fillStyle = accent;
      g.font = fontFor({ fontSize: 10, bold: true, family: 'sans' });
      g.textBaseline = 'bottom';
      g.fillText(`+${cards.length - visible} more`, x + 10, top + columnRect.h - 8);
      g.textBaseline = 'middle';
    }
  }
  g.restore();
}

function drawCard(g, card) {
  const dark = state.settings.theme === 'dark';
  const fill = dark ? '#202029' : card.fill || '#FFFFFF';
  const textColor = dark ? '#f1f1f7' : card.textColor || '#1A1A1A';
  const accent = card.accent || '#4262FF';
  const pad = 14;
  const left = card.x + pad + 6;
  const width = Math.max(20, card.w - (pad + 6) * 2);
  let y = card.y + pad;

  g.save();
  g.fillStyle = 'rgba(5, 0, 56, 0.10)';
  roundRect(g, card.x, card.y + 4, card.w, card.h, 10);
  g.fill();
  g.fillStyle = fill;
  g.strokeStyle = dark ? '#3a3a48' : '#E1E1E8';
  g.lineWidth = 1 / renderZoom;
  roundRect(g, card.x, card.y, card.w, card.h, 10);
  g.fill();
  g.stroke();

  g.save();
  roundRect(g, card.x, card.y, card.w, card.h, 10);
  g.clip();
  g.fillStyle = accent;
  g.fillRect(card.x, card.y, 5, card.h);
  g.restore();

  if (state.inlineEditId === card.id) {
    g.restore();
    return;
  }

  const title = card.title || 'Card';
  const titleFit = fitText(title, width, Math.min(46, card.h * 0.32), {
    fontSize: 15,
    bold: true,
    family: 'sans',
  });
  g.save();
  g.beginPath();
  g.rect(left, y, width, titleFit.height);
  g.clip();
  g.fillStyle = textColor;
  g.font = fontFor({ fontSize: titleFit.fontSize, bold: true, family: 'sans' });
  drawTextBlock(g, titleFit, { x: left, y, w: width, h: titleFit.height }, {
    align: 'left',
    valign: 'top',
  });
  g.restore();
  y += titleFit.height + 6;

  const checklist = card.checklist || [];
  const itemH = 18;
  const checklistH = checklist.length * itemH;
  const bottom = card.y + card.h - pad;
  const bodySpace = Math.max(0, bottom - y - checklistH - (checklist.length ? 8 : 0));
  if (card.body && bodySpace > 10) {
    const bodyFit = fitText(card.body, width, bodySpace, { fontSize: 11, family: 'sans', minSize: 7 });
    g.save();
    g.beginPath();
    g.rect(left, y, width, bodySpace);
    g.clip();
    g.fillStyle = dark ? '#b9b9c8' : '#5B5B6B';
    g.font = fontFor({ fontSize: bodyFit.fontSize, family: 'sans' });
    drawTextBlock(g, bodyFit, { x: left, y, w: width, h: bodySpace }, {
      align: 'left',
      valign: 'top',
    });
    g.restore();
    y += bodySpace + (checklist.length ? 8 : 0);
  }

  for (const item of checklist) {
    if (y + itemH > bottom) break;
    const box = 11;
    const boxY = y + (itemH - box) / 2;
    if (item.done) {
      g.fillStyle = accent;
      roundRect(g, left, boxY, box, box, 2.5);
      g.fill();
      g.strokeStyle = '#fff';
      g.lineWidth = 1.5 / renderZoom;
      g.beginPath();
      g.moveTo(left + 2.4, boxY + box / 2);
      g.lineTo(left + 4.6, boxY + box - 3);
      g.lineTo(left + box - 2, boxY + 2.8);
      g.stroke();
    } else {
      g.strokeStyle = dark ? '#8a8aa0' : '#9A9AAB';
      g.lineWidth = 1.4 / renderZoom;
      roundRect(g, left, boxY, box, box, 2.5);
      g.stroke();
    }
    const text = item.text || '';
    if (text) {
      const textLeft = left + box + 7;
      const textW = Math.max(10, width - box - 7);
      const fit = fitText(text, textW, itemH, { fontSize: 10.5, family: 'sans', minSize: 7 });
      g.fillStyle = item.done ? (dark ? '#7f7f97' : '#9A9AAB') : textColor;
      g.font = fontFor({ fontSize: fit.fontSize, family: 'sans' });
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.fillText(text, textLeft, y + itemH / 2);
      if (item.done) {
        const w = Math.min(textW, measureSingleLine(text, g.font));
        g.strokeStyle = dark ? '#7f7f97' : '#9A9AAB';
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(textLeft, y + itemH / 2);
        g.lineTo(textLeft + w, y + itemH / 2);
        g.stroke();
      }
    }
    y += itemH;
  }

  g.restore();
}

function drawMindmap(g, map) {
  const dark = state.settings.theme === 'dark';
  const layout = mindmapLayout(map);
  const { nodes, cx, cy, center } = layout;
  if (!nodes.length) return;
  const centerW = center.w;
  const centerH = center.h;
  const textColor = dark ? '#f1f1f7' : map.textColor || '#1A1A1A';
  const branchFill = dark ? '#262631' : map.branchFill || '#FFFFFF';

  g.save();
  g.lineWidth = 2 / Math.max(0.5, renderZoom * 0.9);
  for (const node of nodes) {
    const dx = node.cx - cx;
    const dy = node.cy - cy;
    const len = Math.max(1, Math.hypot(dx, dy));
    const qx = (cx + node.cx) / 2 - (dy / len) * 22;
    const qy = (cy + node.cy) / 2 + (dx / len) * 22;
    g.strokeStyle = node.color;
    g.globalAlpha = 0.65;
    g.beginPath();
    g.moveTo(cx, cy);
    g.quadraticCurveTo(qx, qy, node.cx, node.cy);
    g.stroke();
  }
  g.globalAlpha = 1;

  for (const node of nodes) {
    g.fillStyle = branchFill;
    g.strokeStyle = node.color;
    g.lineWidth = 1.5;
    roundRect(g, node.x, node.y, node.w, node.h, 10);
    g.fill();
    g.stroke();
    const fit = fitText(node.text, node.w - 20, node.h - 14, {
      fontSize: 12,
      family: 'sans',
    });
    g.fillStyle = textColor;
    g.font = fontFor({ fontSize: fit.fontSize, family: 'sans' });
    g.save();
    g.beginPath();
    g.rect(node.x + 10, node.y + 7, node.w - 20, node.h - 14);
    g.clip();
    drawTextBlock(g, fit, { x: node.x + 10, y: node.y + 7, w: node.w - 20, h: node.h - 14 }, {
      align: 'center',
      valign: 'middle',
    });
    g.restore();
  }

  for (const node of nodes) {
    for (const child of node.children) {
      g.strokeStyle = node.color;
      g.globalAlpha = 0.45;
      g.lineWidth = 1.3;
      g.beginPath();
      g.moveTo(node.cx, node.cy);
      g.quadraticCurveTo(
        (node.cx + child.cx) / 2,
        (node.cy + child.cy) / 2,
        child.cx,
        child.cy,
      );
      g.stroke();
      g.globalAlpha = 1;
      g.fillStyle = branchFill;
      g.strokeStyle = node.color;
      g.lineWidth = 1.1;
      roundRect(g, child.x, child.y, child.w, child.h, 8);
      g.fill();
      g.stroke();
      const fit = fitText(child.text, child.w - 14, child.h - 10, { fontSize: 9.5, family: 'sans' });
      g.fillStyle = textColor;
      g.font = fontFor({ fontSize: fit.fontSize, family: 'sans' });
      g.save();
      g.beginPath();
      g.rect(child.x + 7, child.y + 5, child.w - 14, child.h - 10);
      g.clip();
      drawTextBlock(g, fit, { x: child.x + 7, y: child.y + 5, w: child.w - 14, h: child.h - 10 }, {
        align: 'center',
        valign: 'middle',
      });
      g.restore();
    }
  }

  g.fillStyle = map.accent || '#4262FF';
  roundRect(g, cx - centerW / 2, cy - centerH / 2, centerW, centerH, 14);
  g.fill();
  const titleFit = fitText(map.title || 'Central idea', centerW - 24, centerH - 16, {
    fontSize: 15,
    bold: true,
    family: 'sans',
  });
  g.fillStyle = '#FFFFFF';
  g.font = fontFor({ fontSize: titleFit.fontSize, bold: true, family: 'sans' });
  g.save();
  g.beginPath();
  g.rect(cx - centerW / 2 + 12, cy - centerH / 2 + 8, centerW - 24, centerH - 16);
  g.clip();
  drawTextBlock(
    g,
    titleFit,
    { x: cx - centerW / 2 + 12, y: cy - centerH / 2 + 8, w: centerW - 24, h: centerH - 16 },
    { align: 'center', valign: 'middle' },
  );
  g.restore();
  g.restore();
}

function drawFileAttachment(g, file) {
  const dark = state.settings.theme === 'dark';
  const ext = (file.name.split('.').pop() || 'FILE').toUpperCase().slice(0, 5);
  const accent = /pdf/i.test(file.mime) || /pdf/i.test(file.name)
    ? '#E5484D'
    : /zip|rar|7z/i.test(file.mime) || /zip|rar|7z/i.test(file.name)
      ? '#F59E0B'
      : /sheet|excel|csv/i.test(file.mime) || /xls|csv/i.test(file.name)
        ? '#12A594'
        : '#4262FF';
  g.save();
  g.fillStyle = 'rgba(5, 0, 56, 0.10)';
  roundRect(g, file.x, file.y + 3, file.w, file.h, 9);
  g.fill();
  g.fillStyle = dark ? '#202029' : '#FFFFFF';
  g.strokeStyle = dark ? '#3a3a48' : '#E1E1E8';
  g.lineWidth = 1 / renderZoom;
  roundRect(g, file.x, file.y, file.w, file.h, 9);
  g.fill();
  g.stroke();

  const iconW = 46;
  const iconH = 56;
  const iconX = file.x + 14;
  const iconY = file.y + (file.h - iconH) / 2;
  g.fillStyle = accent;
  roundRect(g, iconX, iconY, iconW, iconH, 6);
  g.fill();
  g.fillStyle = '#fff';
  g.font = fontFor({ fontSize: 9, bold: true, family: 'sans' });
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(ext, iconX + iconW / 2, iconY + iconH - 14);

  const textX = iconX + iconW + 12;
  const textW = Math.max(20, file.x + file.w - textX - 12);
  const titleFit = fitText(file.name || 'Attachment', textW, 38, {
    fontSize: 12.5,
    bold: true,
    family: 'sans',
  });
  g.fillStyle = dark ? '#f1f1f7' : '#1A1A1A';
  g.font = fontFor({ fontSize: titleFit.fontSize, bold: true, family: 'sans' });
  g.textAlign = 'left';
  g.textBaseline = 'top';
  drawTextBlock(g, titleFit, { x: textX, y: file.y + 16, w: textW, h: 38 }, {
    align: 'left',
    valign: 'top',
  });

  g.fillStyle = dark ? '#a7a7b8' : '#6B6B7B';
  g.font = fontFor({ fontSize: 10.5, family: 'sans' });
  g.fillText(
    `${formatBytes(file.size)} · Double-click to save`,
    textX,
    file.y + file.h - 28,
  );
  g.restore();
}

function formatBytes(size) {
  if (!size) return '0 KB';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function drawEmbed(g, embed) {
  const dark = state.settings.theme === 'dark';
  g.save();
  g.fillStyle = dark ? '#202029' : '#FFFFFF';
  g.strokeStyle = dark ? '#3a3a48' : '#E1E1E8';
  g.lineWidth = 1.2;
  roundRect(g, embed.x, embed.y, embed.w, embed.h, 8);
  g.fill();
  g.stroke();

  if (embed.preview) {
    let host = embed.url;
    try {
      host = new URL(embed.url).hostname.replace(/^www\./, '');
    } catch {
      /* keep raw url */
    }
    g.save();
    roundRect(g, embed.x, embed.y, embed.w, embed.h, 8);
    g.clip();
    const entry = getImage(embed.preview);
    if (entry.ready && entry.img) {
      const img = entry.img;
      const iw = img.naturalWidth || embed.w;
      const ih = img.naturalHeight || embed.h;
      const scale = Math.max(embed.w / iw, embed.h / ih);
      const sw = embed.w / scale;
      const sh = embed.h / scale;
      g.drawImage(
        img,
        (iw - sw) / 2,
        (ih - sh) / 2,
        sw,
        sh,
        embed.x,
        embed.y,
        embed.w,
        embed.h,
      );
    } else {
      g.fillStyle = dark ? '#2a2a35' : '#ECECF1';
      g.fillRect(embed.x, embed.y, embed.w, embed.h);
    }
    const barH = 42;
    g.fillStyle = 'rgba(5, 0, 56, 0.72)';
    g.fillRect(embed.x, embed.y + embed.h - barH, embed.w, barH);
    g.fillStyle = '#fff';
    g.font = fontFor({ fontSize: 13, bold: true });
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.fillText(embed.title || 'Embed', embed.x + 12, embed.y + embed.h - barH + 15);
    g.fillStyle = 'rgba(255,255,255,0.72)';
    g.font = fontFor({ fontSize: 10.5 });
    g.fillText(host, embed.x + 12, embed.y + embed.h - barH + 30);
    g.restore();
    g.restore();
    return;
  }

  g.fillStyle = '#4262FF';
  g.beginPath();
  g.arc(embed.x + 28, embed.y + 30, 12, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = '#fff';
  g.lineWidth = 1.6;
  g.beginPath();
  g.moveTo(embed.x + 24, embed.y + 34);
  g.lineTo(embed.x + 28, embed.y + 30);
  g.lineTo(embed.x + 24, embed.y + 26);
  g.stroke();

  g.fillStyle = dark ? '#f1f1f7' : '#1A1A1A';
  g.font = fontFor({ fontSize: 15, bold: true });
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  g.fillText(embed.title || 'Embed', embed.x + 50, embed.y + 26);

  let host = embed.url;
  try {
    host = new URL(embed.url).hostname.replace(/^www\./, '');
  } catch {
    /* keep the raw url */
  }
  g.fillStyle = dark ? '#a7a7b8' : '#6B6B7B';
  g.font = fontFor({ fontSize: 11 });
  g.fillText(host, embed.x + 50, embed.y + 43);

  g.fillStyle = dark ? '#a7a7b8' : '#8A8A99';
  g.font = fontFor({ fontSize: 11 });
  g.fillText('Open link · double-click', embed.x + 18, embed.y + embed.h - 18);
  g.restore();
}

function drawSticky(g, sticky, forExport = false) {
  const { x, y, w, h } = sticky;
  const pad = 16;
  g.save();

  // Level of detail: dense, zoomed-out boards skip shadows, borders and
  // rounded corners so thousands of notes stay interactive.
  const flat = renderLod.dense && renderZoom < 1;
  if (flat) {
    g.fillStyle = sticky.fill || '#FFED75';
    g.fillRect(x, y, w, h);
  } else {
    // A soft geometric shadow instead of canvas shadowBlur: dramatically faster
    // when many notes are on screen, and visually almost identical.
    g.fillStyle = 'rgba(5, 0, 56, 0.09)';
    roundRect(g, x, y + 3, w, h, 3);
    g.fill();

    g.fillStyle = sticky.fill || '#FFED75';
    roundRect(g, x, y, w, h, 3);
    g.fill();

    g.strokeStyle = 'rgba(5, 0, 56, 0.055)';
    g.lineWidth = 1 / renderZoom;
    g.stroke();
  }

  const placeholder = !sticky.text && !sticky.rich && !forExport;
  const text = sticky.text || (placeholder ? TEXT_PLACEHOLDERS.sticky : '');
  if ((text || sticky.rich) && state.editingId !== sticky.id && renderZoom >= renderLod.textMinZoom) {
    const maxW = w - pad * 2;
    const maxH = h - pad * 2;
    if (sticky.rich) {
      const fit = fitRichText(sticky.rich, maxW, maxH, {
        fontSize: sticky.fontSize || 16,
        bold: Boolean(sticky.bold),
        italic: Boolean(sticky.italic),
        family: sticky.fontFamily || 'sans',
        lineHeightRatio: sticky.lineHeight || 1.35,
      });
      if (fit.height > maxH + 0.5) {
        roundRect(g, x, y, w, h, 3);
        g.clip();
      }
      drawRichTextBlock(
        g,
        fit,
        { x: x + pad, y: y + pad, w: maxW, h: maxH },
        {
          align: sticky.align || 'center',
          valign: 'middle',
          color: sticky.textColor || '#1A1A1A',
          bold: Boolean(sticky.bold),
          italic: Boolean(sticky.italic),
          family: sticky.fontFamily || 'sans',
        },
      );
    } else {
      const fit = fitText(text, maxW, maxH, {
        fontSize: sticky.fontSize || 16,
        bold: Boolean(sticky.bold),
        italic: Boolean(sticky.italic),
        family: sticky.fontFamily || 'sans',
        lineHeightRatio: sticky.lineHeight || 1.35,
      });
      const overflow = fit.height > maxH + 0.5;
      if (overflow) {
        roundRect(g, x, y, w, h, 3);
        g.clip();
      }
      g.fillStyle = placeholder ? 'rgba(5, 0, 56, 0.34)' : sticky.textColor || '#1A1A1A';
      g.font = fontFor({
        fontSize: fit.fontSize,
        bold: Boolean(sticky.bold),
        italic: Boolean(sticky.italic),
        family: sticky.fontFamily || 'sans',
      });
      drawTextBlock(g, fit, { x: x + pad, y: y + pad, w: maxW, h: maxH }, {
        align: sticky.align || 'center',
        valign: 'middle',
      });
    }
  }

  if (sticky.tags && sticky.tags.length && renderZoom >= Math.max(0.3, renderLod.textMinZoom)) {
    const dark = state.settings.theme === 'dark';
    const font = fontFor({ fontSize: 9, bold: true });
    g.font = font;
    let tx = x + 9;
    const ty = y + h - 16;
    for (const tag of sticky.tags.slice(0, 3)) {
      const width = measureSingleLine(tag, font) + 10;
      if (tx + width > x + w - 8) break;
      g.fillStyle = dark ? 'rgba(255,255,255,0.14)' : 'rgba(5,0,56,0.09)';
      roundRect(g, tx, ty - 8, width, 15, 4);
      g.fill();
      g.fillStyle = dark ? 'rgba(255,255,255,0.75)' : 'rgba(5,0,56,0.68)';
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.fillText(tag, tx + 5, ty);
      tx += width + 4;
    }
    if (sticky.tags.length > 3) {
      g.fillStyle = dark ? 'rgba(255,255,255,0.6)' : 'rgba(5,0,56,0.5)';
      g.fillText(`+${sticky.tags.length - 3}`, tx, ty);
    }
    g.textAlign = 'left';
  }
  g.restore();
}

function drawTextObject(g, obj, forExport = false) {
  if (state.editingId === obj.id || renderZoom < renderLod.textMinZoom) return;
  const placeholder = !obj.text && !obj.rich && !forExport;
  if (!obj.text && !obj.rich && !placeholder) return;
  const pad = 6;
  const width = Math.max(20, obj.w - pad * 2);
  const dark = state.settings.theme === 'dark';
  const color = resolveTextColor(obj, dark);
  const text = obj.text || (placeholder ? TEXT_PLACEHOLDERS.text : '');
  g.save();
  g.fillStyle = color;
  if (obj.rich) {
    const layout = layoutRichText(obj.rich, width, {
      fontSize: obj.fontSize || 20,
      bold: Boolean(obj.bold),
      italic: Boolean(obj.italic),
      family: obj.fontFamily || 'sans',
      lineHeightRatio: obj.lineHeight || 1.35,
    });
    drawRichTextBlock(
      g,
      layout,
      { x: obj.x + pad, y: obj.y + pad, w: width, h: layout.height },
      {
        align: obj.align || 'left',
        valign: 'top',
        color,
        bold: Boolean(obj.bold),
        italic: Boolean(obj.italic),
        family: obj.fontFamily || 'sans',
      },
    );
  } else {
    const font = fontFor({
      fontSize: obj.fontSize,
      bold: obj.bold,
      italic: obj.italic,
      family: obj.fontFamily || 'sans',
    });
    const layout = layoutText(text, width, font, obj.fontSize, obj.lineHeight || 1.35);
    g.font = font;
    if (placeholder) g.globalAlpha = 0.34;
    drawTextBlock(g, layout, {
      x: obj.x + pad,
      y: obj.y + pad,
      w: width,
      h: layout.height,
    }, { align: obj.align || 'left', valign: 'top' });
    if (placeholder) g.globalAlpha = 1;
  }
  g.restore();
}

function drawShape(g, shape, forExport = false) {
  g.save();

  const dark = state.settings.theme === 'dark';
  const textColor = resolveTextColor(shape, dark);
  const gradient = shape.fillGradient?.stops?.length >= 2 ? shape.fillGradient : null;
  const hasFill = Boolean(gradient) || (shape.fill && shape.fill !== 'transparent' && shape.fill !== 'none');

  if (hasFill) {
    shapePath(g, shape);
    g.fillStyle = gradient ? shapeGradient(g, shape, gradient) : shape.fill;
    g.fill();
  }

  if (shape.strokeWidth > 0) {
    shapePath(g, shape);
    g.strokeStyle = shape.stroke || '#1A1A1A';
    g.lineWidth = shape.strokeWidth;
    g.lineJoin = 'round';
    if (shape.dash) g.setLineDash([8, 6]);
    g.stroke();
    g.setLineDash([]);
  }

  const placeholder = !shape.text && !shape.rich && !forExport;
  if ((shape.text || shape.rich || placeholder) && renderZoom >= renderLod.textMinZoom) {
    const padX = 18;
    const padY = 12;
    if (state.editingId === shape.id) {
      g.restore();
      return;
    }
    const maxW = Math.max(16, shape.w - padX * 2);
    const maxH = Math.max(16, shape.h - padY * 2);
    if (shape.rich) {
      const fit = fitRichText(shape.rich, maxW, maxH, {
        fontSize: shape.fontSize || 16,
        bold: Boolean(shape.bold),
        italic: Boolean(shape.italic),
        family: shape.fontFamily || 'sans',
        lineHeightRatio: shape.lineHeight || 1.35,
      });
      if (fit.height > maxH + 0.5) {
        g.save();
        shapePath(g, shape);
        g.clip();
      }
      drawRichTextBlock(
        g,
        fit,
        { x: shape.x + padX, y: shape.y + padY, w: maxW, h: maxH },
        {
          align: shape.align || 'center',
          valign: 'middle',
          color: textColor,
          bold: Boolean(shape.bold),
          italic: Boolean(shape.italic),
          family: shape.fontFamily || 'sans',
        },
      );
      if (fit.height > maxH + 0.5) g.restore();
    } else {
      const source = shape.text || (placeholder ? TEXT_PLACEHOLDERS.shape : '');
      const fit = fitText(source, maxW, maxH, {
        fontSize: shape.fontSize || 16,
        bold: Boolean(shape.bold),
        italic: Boolean(shape.italic),
        family: shape.fontFamily || 'sans',
        lineHeightRatio: shape.lineHeight || 1.35,
      });
      g.fillStyle = textColor;
      if (placeholder) g.globalAlpha = 0.34;
      g.font = fontFor({
        fontSize: fit.fontSize,
        bold: Boolean(shape.bold),
        italic: Boolean(shape.italic),
        family: shape.fontFamily || 'sans',
      });
      if (fit.height > maxH + 0.5) {
        g.save();
        shapePath(g, shape);
        g.clip();
      }
      drawTextBlock(
        g,
        fit,
        {
          x: shape.x + padX,
          y: shape.y + padY,
          w: maxW,
          h: maxH,
        },
        { align: shape.align || 'center', valign: 'middle' },
      );
      if (fit.height > maxH + 0.5) g.restore();
      if (placeholder) g.globalAlpha = 1;
    }
  }

  g.restore();
}

function shapeGradient(g, shape, gradient) {
  const angle = ((gradient.angle || 0) * Math.PI) / 180;
  const cx = shape.x + shape.w / 2;
  const cy = shape.y + shape.h / 2;
  const len = Math.abs(shape.w * Math.cos(angle)) + Math.abs(shape.h * Math.sin(angle));
  const dx = (Math.cos(angle) * len) / 2;
  const dy = (Math.sin(angle) * len) / 2;
  const fill = g.createLinearGradient(cx - dx, cy - dy, cx + dx, cy + dy);
  for (const stop of gradient.stops) {
    fill.addColorStop(Math.min(1, Math.max(0, stop.at)), stop.color);
  }
  return fill;
}

function shapePath(g, shape) {
  const { x, y, w, h, kind } = shape;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const rx = w / 2;
  const ry = h / 2;
  const polygon = (points) => {
    g.beginPath();
    g.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i += 1) g.lineTo(points[i].x, points[i].y);
    g.closePath();
  };
  const regular = (sides) => {
    const points = [];
    for (let i = 0; i < sides; i += 1) {
      const angle = -Math.PI / 2 + (i * Math.PI * 2) / sides;
      points.push({ x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry });
    }
    polygon(points);
  };

  g.beginPath();
  switch (kind) {
    case 'round':
      roundRect(g, x, y, w, h, Math.min(18, w / 4, h / 4));
      break;
    case 'ellipse':
      g.ellipse(cx, cy, Math.abs(rx), Math.abs(ry), 0, 0, Math.PI * 2);
      break;
    case 'triangle':
      polygon([
        { x: cx, y },
        { x: x + w, y: y + h },
        { x, y: y + h },
      ]);
      break;
    case 'diamond':
      polygon([
        { x: cx, y },
        { x: x + w, y: cy },
        { x: cx, y: y + h },
        { x, y: cy },
      ]);
      break;
    case 'star': {
      const points = [];
      const inner = 0.44;
      for (let i = 0; i < 10; i += 1) {
        const angle = -Math.PI / 2 + (i * Math.PI) / 5;
        const factor = i % 2 === 0 ? 1 : inner;
        points.push({
          x: cx + Math.cos(angle) * rx * factor,
          y: cy + Math.sin(angle) * ry * factor,
        });
      }
      polygon(points);
      break;
    }
    case 'pentagon':
      regular(5);
      break;
    case 'hexagon':
      regular(6);
      break;
    case 'octagon':
      regular(8);
      break;
    case 'parallelogram': {
      const skew = Math.min(w * 0.22, h * 0.5);
      polygon([
        { x: x + skew, y },
        { x: x + w, y },
        { x: x + w - skew, y: y + h },
        { x, y: y + h },
      ]);
      break;
    }
    case 'trapezoid': {
      const inset = w * 0.18;
      polygon([
        { x: x + inset, y },
        { x: x + w - inset, y },
        { x: x + w, y: y + h },
        { x, y: y + h },
      ]);
      break;
    }
    case 'pill':
      roundRect(g, x, y, w, h, Math.min(w, h) / 2);
      break;
    case 'speech': {
      const bodyH = h * 0.8;
      g.moveTo(x + 12, y);
      g.lineTo(x + w - 12, y);
      g.quadraticCurveTo(x + w, y, x + w, y + 12);
      g.lineTo(x + w, y + bodyH - 12);
      g.quadraticCurveTo(x + w, y + bodyH, x + w - 12, y + bodyH);
      g.lineTo(x + w * 0.4, y + bodyH);
      g.lineTo(x + w * 0.28, y + h);
      g.lineTo(x + w * 0.3, y + bodyH);
      g.lineTo(x + 12, y + bodyH);
      g.quadraticCurveTo(x, y + bodyH, x, y + bodyH - 12);
      g.lineTo(x, y + 12);
      g.quadraticCurveTo(x, y, x + 12, y);
      g.closePath();
      break;
    }
    case 'cylinder': {
      const cap = Math.min(h * 0.16, 28);
      g.moveTo(x, y + cap);
      g.bezierCurveTo(x, y - cap * 0.55, x + w, y - cap * 0.55, x + w, y + cap);
      g.lineTo(x + w, y + h - cap);
      g.bezierCurveTo(x + w, y + h + cap * 0.55, x, y + h + cap * 0.55, x, y + h - cap);
      g.closePath();
      break;
    }
    case 'cloud':
      g.moveTo(x + w * 0.25, y + h * 0.82);
      g.bezierCurveTo(x - w * 0.08, y + h * 0.82, x - w * 0.04, y + h * 0.45, x + w * 0.18, y + h * 0.42);
      g.bezierCurveTo(x + w * 0.14, y + h * 0.1, x + w * 0.48, y - h * 0.06, x + w * 0.58, y + h * 0.2);
      g.bezierCurveTo(x + w * 0.78, y + h * 0.04, x + w * 1.05, y + h * 0.24, x + w * 0.94, y + h * 0.47);
      g.bezierCurveTo(x + w * 1.1, y + h * 0.58, x + w * 1.02, y + h * 0.84, x + w * 0.78, y + h * 0.82);
      g.closePath();
      break;
    case 'cross': {
      const t = Math.min(w, h) * 0.32;
      const x1 = x + (w - t) / 2;
      const x2 = x1 + t;
      const y1 = y + (h - t) / 2;
      const y2 = y1 + t;
      polygon([
        { x: x1, y },
        { x: x2, y },
        { x: x2, y: y1 },
        { x: x + w, y: y1 },
        { x: x + w, y: y2 },
        { x: x2, y: y2 },
        { x: x2, y: y + h },
        { x: x1, y: y + h },
        { x: x1, y: y2 },
        { x, y: y2 },
        { x, y: y1 },
        { x: x1, y: y1 },
      ]);
      break;
    }
    case 'chevron':
      polygon([
        { x, y },
        { x: x + w * 0.68, y },
        { x: x + w, y: cy },
        { x: x + w * 0.68, y: y + h },
        { x, y: y + h },
        { x: x + w * 0.32, y: cy },
      ]);
      break;
    case 'document':
      g.moveTo(x, y);
      g.lineTo(x + w, y);
      g.lineTo(x + w, y + h * 0.84);
      g.bezierCurveTo(x + w * 0.76, y + h * 0.7, x + w * 0.52, y + h, x + w * 0.26, y + h * 0.88);
      g.bezierCurveTo(x + w * 0.14, y + h * 0.83, x + w * 0.06, y + h * 0.94, x, y + h * 0.86);
      g.closePath();
      break;
    case 'brace':
      g.moveTo(x + w * 0.7, y);
      g.lineTo(x + w * 0.28, y);
      g.quadraticCurveTo(x, y, x, y + h * 0.3);
      g.lineTo(x, y + h * 0.4);
      g.lineTo(x + w * 0.22, y + h * 0.5);
      g.lineTo(x, y + h * 0.6);
      g.lineTo(x, y + h * 0.7);
      g.quadraticCurveTo(x, y + h, x + w * 0.28, y + h);
      g.lineTo(x + w * 0.7, y + h);
      break;
    case 'banner':
      polygon([
        { x: x + w * 0.05, y },
        { x: x + w * 0.95, y },
        { x: x + w, y: y + h * 0.2 },
        { x: x + w * 0.95, y: y + h * 0.78 },
        { x: x + w * 0.5, y: y + h },
        { x: x + w * 0.05, y: y + h * 0.78 },
        { x, y: y + h * 0.2 },
      ]);
      break;
    case 'note':
      g.moveTo(x, y);
      g.lineTo(x + w * 0.78, y);
      g.lineTo(x + w, y + h * 0.22);
      g.lineTo(x + w, y + h);
      g.lineTo(x, y + h);
      g.closePath();
      g.moveTo(x + w * 0.78, y);
      g.lineTo(x + w * 0.78, y + h * 0.22);
      g.lineTo(x + w, y + h * 0.22);
      break;
    case 'heart':
      g.moveTo(x + w / 2, y + h * 0.92);
      g.bezierCurveTo(x - w * 0.08, y + h * 0.58, x + w * 0.08, y + h * 0.02, x + w / 2, y + h * 0.28);
      g.bezierCurveTo(x + w * 0.92, y + h * 0.02, x + w * 1.08, y + h * 0.58, x + w / 2, y + h * 0.92);
      g.closePath();
      break;
    case 'shield':
      g.moveTo(x + w / 2, y);
      g.lineTo(x + w, y + h * 0.16);
      g.lineTo(x + w, y + h * 0.55);
      g.quadraticCurveTo(x + w, y + h * 0.86, x + w / 2, y + h);
      g.quadraticCurveTo(x, y + h * 0.86, x, y + h * 0.55);
      g.lineTo(x, y + h * 0.16);
      g.closePath();
      break;
    case 'lightning':
      polygon([
        { x: x + w * 0.58, y },
        { x: x + w * 0.18, y: y + h * 0.56 },
        { x: x + w * 0.46, y: y + h * 0.56 },
        { x: x + w * 0.32, y: y + h },
        { x: x + w * 0.84, y: y + h * 0.42 },
        { x: x + w * 0.54, y: y + h * 0.42 },
      ]);
      break;
    case 'block-arrow-right':
      polygon([
        { x, y: y + h * 0.24 },
        { x: x + w * 0.56, y: y + h * 0.24 },
        { x: x + w * 0.56, y },
        { x: x + w, y: y + h / 2 },
        { x: x + w * 0.56, y: y + h },
        { x: x + w * 0.56, y: y + h * 0.76 },
        { x, y: y + h * 0.76 },
      ]);
      break;
    case 'block-arrow-left':
      polygon([
        { x: x + w, y: y + h * 0.24 },
        { x: x + w * 0.44, y: y + h * 0.24 },
        { x: x + w * 0.44, y },
        { x, y: y + h / 2 },
        { x: x + w * 0.44, y: y + h },
        { x: x + w * 0.44, y: y + h * 0.76 },
        { x: x + w, y: y + h * 0.76 },
      ]);
      break;
    case 'double-arrow':
      polygon([
        { x, y: y + h / 2 },
        { x: x + w * 0.22, y },
        { x: x + w * 0.22, y: y + h * 0.32 },
        { x: x + w * 0.78, y: y + h * 0.32 },
        { x: x + w * 0.78, y },
        { x: x + w, y: y + h / 2 },
        { x: x + w * 0.78, y: y + h },
        { x: x + w * 0.78, y: y + h * 0.68 },
        { x: x + w * 0.22, y: y + h * 0.68 },
        { x: x + w * 0.22, y: y + h },
      ]);
      break;
    default:
      g.rect(x, y, w, h);
  }
}

function drawLineObject(g, line) {
  g.save();
  g.strokeStyle = line.color || '#1A1A1A';
  g.lineWidth = line.width || 2;
  g.lineCap = 'round';
  if (line.dash) g.setLineDash([8, 7]);
  g.beginPath();
  g.moveTo(line.x1, line.y1);
  g.lineTo(line.x2, line.y2);
  g.stroke();
  g.setLineDash([]);
  const size = clamp(9 + line.width * 2, 11, 28);
  if (line.arrowStart) {
    drawArrowHead(g, { x: line.x1, y: line.y1 }, { x: line.x2, y: line.y2 }, line.color, size);
  }
  if (line.arrowEnd) {
    drawArrowHead(g, { x: line.x2, y: line.y2 }, { x: line.x1, y: line.y1 }, line.color, size);
  }
  g.restore();
}

function drawImageObject(g, image) {
  const entry = getImage(image.src);
  g.save();
  roundRect(g, image.x, image.y, image.w, image.h, 4);
  g.clip();

  if (entry.ready && entry.img) {
    const img = entry.img;
    const iw = img.naturalWidth || image.naturalW || image.w;
    const ih = img.naturalHeight || image.naturalH || image.h;
    const crop = image.crop;
    const source = crop
      ? {
          x: crop.x * iw,
          y: crop.y * ih,
          w: Math.max(1, crop.w * iw),
          h: Math.max(1, crop.h * ih),
        }
      : { x: 0, y: 0, w: iw, h: ih };

    if (image.fit === 'contain') {
      g.fillStyle = 'rgba(5, 0, 56, 0.05)';
      g.fillRect(image.x, image.y, image.w, image.h);
      const scale = Math.min(image.w / source.w, image.h / source.h);
      const dw = source.w * scale;
      const dh = source.h * scale;
      g.drawImage(
        img,
        source.x,
        source.y,
        source.w,
        source.h,
        image.x + (image.w - dw) / 2,
        image.y + (image.h - dh) / 2,
        dw,
        dh,
      );
    } else {
      const scale = Math.max(image.w / source.w, image.h / source.h);
      const sw = image.w / scale;
      const sh = image.h / scale;
      const sx = source.x + (source.w - sw) / 2;
      const sy = source.y + (source.h - sh) / 2;
      g.drawImage(img, sx, sy, sw, sh, image.x, image.y, image.w, image.h);
    }
  } else {
    g.fillStyle = '#ECECF1';
    g.fillRect(image.x, image.y, image.w, image.h);
    g.fillStyle = '#A6A6B3';
    g.font = fontFor({ fontSize: 12 });
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(entry.failed ? 'Image unavailable' : 'Loading image…', image.x + image.w / 2, image.y + image.h / 2);
  }
  g.restore();

  g.strokeStyle = 'rgba(5, 0, 56, 0.08)';
  g.lineWidth = 1 / renderZoom;
  roundRect(g, image.x, image.y, image.w, image.h, 4);
  g.stroke();
}

function drawStroke(g, stroke) {
  const pts = stroke.points;
  if (!pts || pts.length === 0) return;
  g.save();
  g.globalAlpha = stroke.opacity ?? 1;
  g.strokeStyle = stroke.color;
  g.fillStyle = stroke.color;
  g.lineCap = 'round';
  g.lineJoin = 'round';

  const pressurePoints = stroke.pressure && pts.length > 1 && pts.some((p) => p.p != null);
  if (pressurePoints) {
    for (let i = 1; i < pts.length; i += 1) {
      const a = pts[i - 1];
      const b = pts[i];
      const pressure = ((a.p ?? 0.5) + (b.p ?? 0.5)) / 2;
      g.lineWidth = Math.max(0.4, stroke.width * (0.28 + pressure * 0.72));
      g.beginPath();
      g.moveTo(a.x, a.y);
      g.lineTo(b.x, b.y);
      g.stroke();
    }
    g.restore();
    return;
  }

  g.lineWidth = stroke.width;

  if (pts.length === 1) {
    g.beginPath();
    g.arc(pts[0].x, pts[0].y, stroke.width / 2, 0, Math.PI * 2);
    g.fill();
  } else {
    g.beginPath();
    g.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length - 1; i += 1) {
      const midX = (pts[i].x + pts[i + 1].x) / 2;
      const midY = (pts[i].y + pts[i + 1].y) / 2;
      g.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
    }
    const last = pts[pts.length - 1];
    g.lineTo(last.x, last.y);
    g.stroke();
  }
  g.restore();
}

function drawConnector(g, conn, route) {
  g.save();
  g.strokeStyle = conn.color || '#6B6B7B';
  g.lineWidth = conn.width || 2;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  if (conn.dashed) g.setLineDash([8, 7]);
  g.beginPath();
  if (route.points) {
    g.moveTo(route.points[0].x, route.points[0].y);
    for (let i = 1; i < route.points.length; i += 1) g.lineTo(route.points[i].x, route.points[i].y);
  } else {
    g.moveTo(route.p1.x, route.p1.y);
    g.bezierCurveTo(route.c1.x, route.c1.y, route.c2.x, route.c2.y, route.p2.x, route.p2.y);
  }
  g.stroke();
  g.setLineDash([]);

  const size = clamp(9 + (conn.width || 2) * 2, 11, 24);
  if (route.points) {
    const last = route.points[route.points.length - 1];
    const prev = route.points[route.points.length - 2] || route.p1;
    const first = route.points[0];
    const next = route.points[1] || route.p2;
    if (conn.arrowEnd) drawArrowHead(g, last, prev, conn.color, size);
    if (conn.arrowStart) drawArrowHead(g, first, next, conn.color, size);
  } else {
    if (conn.arrowStart) drawArrowHead(g, route.p1, route.c1, conn.color, size);
    if (conn.arrowEnd) drawArrowHead(g, route.p2, route.c2, conn.color, size);
  }

  if (conn.label && renderZoom >= 0.3) {
    const box = connectorLabelBox(conn);
    if (box) {
      const font = fontFor({ fontSize: 12, bold: false });
      g.font = font;
      const dark = state.settings.theme === 'dark';
      g.fillStyle = dark ? 'rgba(28, 28, 36, 0.94)' : 'rgba(255, 255, 255, 0.95)';
      g.strokeStyle = dark ? '#3a3a48' : '#E1E1E8';
      g.lineWidth = 1 / renderZoom;
      roundRect(g, box.x, box.y, box.w, box.h, 4);
      g.fill();
      g.stroke();
      g.fillStyle = dark ? '#d5d5e0' : '#3b3b4b';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(conn.label, box.x + box.w / 2, box.y + box.h / 2 + 0.5);
      g.textAlign = 'left';
    }
  }
  g.restore();
}

function drawArrowHead(g, tip, from, color, size) {
  const angle = Math.atan2(tip.y - from.y, tip.x - from.x);
  const spread = Math.PI / 7;
  g.save();
  g.beginPath();
  g.moveTo(tip.x, tip.y);
  g.lineTo(tip.x - size * Math.cos(angle - spread), tip.y - size * Math.sin(angle - spread));
  g.lineTo(tip.x - size * Math.cos(angle + spread), tip.y - size * Math.sin(angle + spread));
  g.closePath();
  g.fillStyle = color || '#1A1A1A';
  g.fill();
  g.restore();
}

function drawTextBlock(g, layout, box, { align = 'left', valign = 'middle' } = {}) {
  const lineHeight = layout.lineHeight;
  const total = layout.lines.length * lineHeight;
  let sy = box.y;
  if (valign === 'middle') sy = box.y + (box.h - total) / 2;
  else if (valign === 'bottom') sy = box.y + box.h - total;

  const tx = align === 'center' ? box.x + box.w / 2 : align === 'right' ? box.x + box.w : box.x;
  g.textAlign = align === 'center' ? 'center' : align === 'right' ? 'right' : 'left';
  g.textBaseline = 'alphabetic';

  // CSS centres the font's ascent + descent inside each line box. Mirror that
  // exactly so canvas text lands where the DOM editor puts it.
  const metrics = g.measureText('Mg');
  let ascent = metrics.fontBoundingBoxAscent;
  let descent = metrics.fontBoundingBoxDescent;
  if (!Number.isFinite(ascent) || ascent <= 0) {
    const parsed = parseFloat(String(g.font).match(/([\d.]+)px/)?.[1] || '');
    const size = layout.fontSize || (Number.isFinite(parsed) ? parsed : lineHeight / 1.35);
    ascent = size * 0.8;
    descent = size * 0.2;
  } else if (!Number.isFinite(descent)) {
    descent = 0;
  }
  const leading = Math.max(0, (lineHeight - (ascent + descent)) / 2);

  for (let i = 0; i < layout.lines.length; i += 1) {
    g.fillText(layout.lines[i], tx, sy + i * lineHeight + leading + ascent);
  }
  g.textAlign = 'left';
  g.textBaseline = 'top';
}

/* -------------------------------------------------------------------------- */
/* Connector preview                                                          */
/* -------------------------------------------------------------------------- */

function drawConnectDraft(g) {
  const draft = state.connectDraft;
  const from = state.objects.find((o) => o.id === draft.fromId);
  if (!from) return;
  const target = state.connectionTargetId
    ? state.objects.find((o) => o.id === state.connectionTargetId)
    : null;
  const endPoint = target
    ? objectCenter(target)
    : { x: draft.x2, y: draft.y2 };

  const p1 = attachPointsFor(from).find((p) => p.side === draft.fromSide) || objectCenter(from);
  const dx = endPoint.x - p1.x;
  const dy = endPoint.y - p1.y;
  const side = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'right' : 'left') : dy >= 0 ? 'bottom' : 'top';
  const off = clamp(Math.hypot(dx, dy) * 0.35, 30, 220);
  const normal = side === 'left' || side === 'right'
    ? { x: side === 'left' ? -1 : 1, y: 0 }
    : { x: 0, y: side === 'top' ? -1 : 1 };
  const c1 = { x: p1.x + normal.x * off, y: p1.y + normal.y * off };
  const c2 = { x: endPoint.x - normal.x * off * 0.4, y: endPoint.y - normal.y * off * 0.4 };

  g.save();
  g.strokeStyle = BLUE;
  g.lineWidth = 2 / state.camera.zoom;
  g.setLineDash([7 / state.camera.zoom, 6 / state.camera.zoom]);
  g.beginPath();
  g.moveTo(p1.x, p1.y);
  g.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, endPoint.x, endPoint.y);
  g.stroke();
  g.setLineDash([]);
  drawArrowHead(g, endPoint, c2, BLUE, 12 / state.camera.zoom);
  g.restore();
}

/* -------------------------------------------------------------------------- */
/* Overlays (screen space)                                                    */
/* -------------------------------------------------------------------------- */

function drawLiveStroke(g) {
  const stroke = state.liveStroke;
  if (!stroke) return;
  g.save();
  g.translate(state.camera.x, state.camera.y);
  g.scale(state.camera.zoom, state.camera.zoom);
  drawObject(g, stroke);
  g.restore();
}

function drawOverlays(g) {
  g.save();
  g.setTransform(dpr, 0, 0, dpr, 0, 0);

  drawLiveStroke(g);
  drawHoverOutline(g);

  const objs = selectedObjects().filter((obj) => !obj.hidden);
  const conns = selectedConnectors();
  const zoom = state.camera.zoom;

  for (const obj of objs) {
    if (state.editingId === obj.id && obj.type === 'text') continue;
    drawWorldPolygon(g, objectCorners(obj), BLUE, 1.5);
  }

  if (objs.length + conns.length > 1) {
    const b = selectionBounds();
    if (b) {
      const a = worldToScreen(b.x, b.y);
      g.strokeStyle = 'rgba(66, 98, 255, 0.9)';
      g.lineWidth = 1.5;
      g.setLineDash([5, 4]);
      g.strokeRect(Math.round(a.x) + 0.5, Math.round(a.y) + 0.5, Math.round(b.w * zoom), Math.round(b.h * zoom));
      g.setLineDash([]);
    }
  }

  for (const conn of conns) {
    const route = connectorRoute(conn);
    if (!route) continue;
    const p1 = worldToScreen(route.p1.x, route.p1.y);
    const p2 = worldToScreen(route.p2.x, route.p2.y);
    g.save();
    g.strokeStyle = BLUE;
    g.lineWidth = 2;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.beginPath();
    if (route.points) {
      const pts = route.points.map((p) => worldToScreen(p.x, p.y));
      g.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i += 1) g.lineTo(pts[i].x, pts[i].y);
    } else {
      const c1 = worldToScreen(route.c1.x, route.c1.y);
      const c2 = worldToScreen(route.c2.x, route.c2.y);
      g.moveTo(p1.x, p1.y);
      g.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, p2.x, p2.y);
    }
    g.stroke();
    g.fillStyle = '#fff';
    g.lineWidth = 1.5;
    for (const p of [p1, p2]) {
      g.beginPath();
      g.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    }
    if (route.points) {
      const last = worldToScreen(route.points[route.points.length - 1].x, route.points[route.points.length - 1].y);
      const prev = worldToScreen(route.points[route.points.length - 2].x, route.points[route.points.length - 2].y);
      const first = worldToScreen(route.points[0].x, route.points[0].y);
      const next = worldToScreen(route.points[1].x, route.points[1].y);
      if (conn.arrowEnd) drawArrowHead(g, last, prev, BLUE, 13);
      if (conn.arrowStart) drawArrowHead(g, first, next, BLUE, 13);
    } else {
      const c1 = worldToScreen(route.c1.x, route.c1.y);
      const c2 = worldToScreen(route.c2.x, route.c2.y);
      if (conn.arrowEnd) drawArrowHead(g, p2, c2, BLUE, 13);
      if (conn.arrowStart) drawArrowHead(g, p1, c1, BLUE, 13);
    }
    g.restore();
  }

  // Connector waypoint handles (only for a single selected connector)
  if (conns.length === 1) {
    const { waypoints, adds } = connectorHandles(conns[0]);
    for (const point of adds) {
      const p = worldToScreen(point.x, point.y);
      g.beginPath();
      g.arc(p.x, p.y, 4, 0, Math.PI * 2);
      g.fillStyle = 'rgba(255, 255, 255, 0.92)';
      g.fill();
      g.strokeStyle = 'rgba(66, 98, 255, 0.55)';
      g.lineWidth = 1;
      g.stroke();
      g.beginPath();
      g.moveTo(p.x - 2, p.y);
      g.lineTo(p.x + 2, p.y);
      g.moveTo(p.x, p.y - 2);
      g.lineTo(p.x, p.y + 2);
      g.stroke();
    }
    for (const point of waypoints) {
      const p = worldToScreen(point.x, point.y);
      const active = state.hoverHandle === `waypoint-${point.index}`;
      g.beginPath();
      g.rect(p.x - 4, p.y - 4, 8, 8);
      g.fillStyle = active ? BLUE : '#fff';
      g.fill();
      g.strokeStyle = BLUE;
      g.lineWidth = 1.5;
      g.stroke();
    }
  }

  // Connection target highlight
  if (state.connectionTargetId) {
    const target = state.objects.find((o) => o.id === state.connectionTargetId);
    if (target) {
      g.strokeStyle = BLUE;
      g.lineWidth = 2;
      g.setLineDash([6, 4]);
      drawWorldPolygon(g, objectCorners(target), BLUE, 2, [6, 4]);
      g.setLineDash([]);
    }
  }

  // Resize handles
  if (!state.editingId) {
    for (const h of getSelectionHandles()) {
      const p = worldToScreen(h.x, h.y);
      const active = state.hoverHandle === h.name;
      g.beginPath();
      g.arc(p.x, p.y, active ? 5.5 : 4.75, 0, Math.PI * 2);
      g.fillStyle = active ? BLUE : '#fff';
      g.fill();
      g.strokeStyle = BLUE;
      g.lineWidth = 1.5;
      g.stroke();
    }
    const rotate = getRotationHandle(zoom);
    if (rotate) {
      const top = worldToScreen(rotate.topX, rotate.topY);
      const p = worldToScreen(rotate.x, rotate.y);
      const active = state.hoverHandle === 'rotate';
      g.strokeStyle = BLUE;
      g.lineWidth = 1.25;
      g.beginPath();
      g.moveTo(top.x, top.y);
      g.lineTo(p.x, p.y);
      g.stroke();
      g.beginPath();
      g.arc(p.x, p.y, active ? 5.5 : 4.75, 0, Math.PI * 2);
      g.fillStyle = active ? BLUE : '#fff';
      g.fill();
      g.strokeStyle = BLUE;
      g.lineWidth = 1.5;
      g.stroke();
      // little rotation arc inside the handle
      g.beginPath();
      g.arc(p.x, p.y, 2.2, -Math.PI * 0.9, Math.PI * 0.35);
      g.strokeStyle = active ? '#fff' : BLUE;
      g.lineWidth = 1.1;
      g.stroke();
    }
  }

  // Attach points for connectors
  if (state.tool === 'connect') {
    const candidates = new Set();
    for (const obj of selectedObjects()) {
      if (!obj.hidden) candidates.add(obj);
    }
    if (state.hover?.kind === 'object') {
      const obj = state.objects.find((o) => o.id === state.hover.id);
      if (obj && !obj.hidden) candidates.add(obj);
    }
    for (const obj of candidates) {
      for (const point of attachPointsFor(obj)) {
        const p = worldToScreen(point.x, point.y);
        g.beginPath();
        g.arc(p.x, p.y, 5, 0, Math.PI * 2);
        g.fillStyle = BLUE;
        g.fill();
        g.strokeStyle = '#fff';
        g.lineWidth = 2;
        g.stroke();
      }
    }
  }

  drawMarquee(g);

  if (state.lasso && state.lasso.length > 1) {
    const pts = state.lasso.map((p) => worldToScreen(p.x, p.y));
    g.save();
    g.beginPath();
    g.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i += 1) g.lineTo(pts[i].x, pts[i].y);
    g.closePath();
    g.fillStyle = 'rgba(66, 98, 255, 0.08)';
    g.fill();
    g.strokeStyle = BLUE;
    g.lineWidth = 1.5;
    g.setLineDash([6, 4]);
    g.stroke();
    g.setLineDash([]);
    g.restore();
  }

  // Smart alignment guides
  if (state.guides.length) {
    g.strokeStyle = '#FF3B8D';
    g.lineWidth = 1;
    for (const guide of state.guides) {
      if (guide.type === 'spacing') {
        const a = guide.axis === 'x'
          ? worldToScreen(guide.from, guide.pos)
          : worldToScreen(guide.pos, guide.from);
        const b = guide.axis === 'x'
          ? worldToScreen(guide.to, guide.pos)
          : worldToScreen(guide.pos, guide.to);
        g.beginPath();
        g.moveTo(Math.round(a.x) + 0.5, Math.round(a.y) + 0.5);
        g.lineTo(Math.round(b.x) + 0.5, Math.round(b.y) + 0.5);
        g.stroke();
        g.beginPath();
        if (guide.axis === 'x') {
          g.moveTo(a.x, a.y - 4);
          g.lineTo(a.x, a.y + 4);
          g.moveTo(b.x, b.y - 4);
          g.lineTo(b.x, b.y + 4);
        } else {
          g.moveTo(a.x - 4, a.y);
          g.lineTo(a.x + 4, a.y);
          g.moveTo(b.x - 4, b.y);
          g.lineTo(b.x + 4, b.y);
        }
        g.stroke();
        continue;
      }
      g.beginPath();
      if (guide.axis === 'x') {
        const p = worldToScreen(guide.pos, 0);
        g.moveTo(Math.round(p.x) + 0.5, 0);
        g.lineTo(Math.round(p.x) + 0.5, cssH);
      } else {
        const p = worldToScreen(0, guide.pos);
        g.moveTo(0, Math.round(p.y) + 0.5);
        g.lineTo(cssW, Math.round(p.y) + 0.5);
      }
      g.stroke();
    }
  }

  g.restore();
}

function drawHoverOutline(g) {
  const hover = state.hover;
  if (!hover) return;
  if (state.selection.has(hover.id)) return;
  if (state.tool !== 'select' && state.tool !== 'connect') return;

  if (hover.kind === 'connector') {
    const conn = state.connectors.find((c) => c.id === hover.id);
    if (!conn) return;
    const route = connectorRoute(conn);
    if (!route) return;
    const p1 = worldToScreen(route.p1.x, route.p1.y);
    const c1 = worldToScreen(route.c1.x, route.c1.y);
    const c2 = worldToScreen(route.c2.x, route.c2.y);
    const p2 = worldToScreen(route.p2.x, route.p2.y);
    g.save();
    g.strokeStyle = 'rgba(66, 98, 255, 0.55)';
    g.lineWidth = 3;
    g.beginPath();
    if (route.points) {
      const pts = route.points.map((p) => worldToScreen(p.x, p.y));
      g.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i += 1) g.lineTo(pts[i].x, pts[i].y);
    } else {
      g.moveTo(p1.x, p1.y);
      g.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, p2.x, p2.y);
    }
    g.stroke();
    g.restore();
    return;
  }

  const obj = state.objects.find((o) => o.id === hover.id);
  if (!obj) return;
  g.save();
  drawWorldPolygon(g, objectCorners(obj), 'rgba(66, 98, 255, 0.5)', 1.25);
  g.restore();
}

function drawWorldPolygon(g, corners, color = BLUE, lineWidth = 1.5, dash = null) {
  if (!corners || corners.length < 2) return;
  const pts = corners.map((p) => worldToScreen(p.x, p.y));
  g.save();
  g.strokeStyle = color;
  g.lineWidth = lineWidth;
  if (dash) g.setLineDash(dash);
  g.beginPath();
  g.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i += 1) g.lineTo(pts[i].x, pts[i].y);
  g.closePath();
  g.stroke();
  g.restore();
}

function drawMarquee(g) {
  if (!state.marquee) return;
  const m = state.marquee;
  const a = worldToScreen(m.x, m.y);
  const w = m.w * state.camera.zoom;
  const h = m.h * state.camera.zoom;
  g.save();
  g.fillStyle = 'rgba(66, 98, 255, 0.08)';
  g.strokeStyle = BLUE;
  g.lineWidth = 1;
  g.fillRect(a.x, a.y, w, h);
  g.strokeRect(Math.round(a.x) + 0.5, Math.round(a.y) + 0.5, Math.round(w), Math.round(h));
  g.restore();
}

/* -------------------------------------------------------------------------- */
/* Image export                                                               */
/* -------------------------------------------------------------------------- */

export function renderBoardToCanvas({
  bounds,
  pixelRatio = 2,
  padding = 48,
  background = '#fff',
  transparent = false,
  clipRect = null,
  hideFrames = false,
}) {
  const b = bounds;
  const width = Math.max(1, b.w + padding * 2);
  const height = Math.max(1, b.h + padding * 2);
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(width * pixelRatio));
  out.height = Math.max(1, Math.round(height * pixelRatio));
  const g = out.getContext('2d');
  g.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  if (!transparent) {
    g.fillStyle = background;
    g.fillRect(0, 0, width, height);
  }
  g.translate(-b.x + padding, -b.y + padding);
  if (clipRect) {
    g.save();
    g.beginPath();
    g.rect(clipRect.x, clipRect.y, clipRect.w, clipRect.h);
    g.clip();
  }
  renderZoom = 1;
  drawBoardContent(g, { cull: null, forExport: true, hideFrames });
  if (clipRect) g.restore();
  return out;
}

/* -------------------------------------------------------------------------- */
/* Vector SVG export                                                          */
/* -------------------------------------------------------------------------- */

function patchSvgContext(g) {
  if (typeof g.setLineDash !== 'function') g.setLineDash = () => {};
  if (typeof g.getLineDash !== 'function') g.getLineDash = () => [];
  if (typeof g.ellipse !== 'function') {
    g.ellipse = function ellipse(cx, cy, rx, ry, rotation = 0) {
      const k = 0.5522847498;
      const cos = Math.cos(rotation);
      const sin = Math.sin(rotation);
      const pt = (x, y) => ({
        x: cx + (x - cx) * cos - (y - cy) * sin,
        y: cy + (x - cx) * sin + (y - cy) * cos,
      });
      const p0 = pt(cx + rx, cy);
      const c1 = pt(cx + rx, cy + ry * k);
      const c2 = pt(cx + rx * k, cy + ry);
      const p1 = pt(cx, cy + ry);
      const c3 = pt(cx - rx * k, cy + ry);
      const c4 = pt(cx - rx, cy + ry * k);
      const p2 = pt(cx - rx, cy);
      const c5 = pt(cx - rx, cy - ry * k);
      const c6 = pt(cx - rx * k, cy - ry);
      const p3 = pt(cx, cy - ry);
      const c7 = pt(cx + rx * k, cy - ry);
      const c8 = pt(cx + rx, cy - ry * k);
      this.moveTo(p0.x, p0.y);
      this.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, p1.x, p1.y);
      this.bezierCurveTo(c3.x, c3.y, c4.x, c4.y, p2.x, p2.y);
      this.bezierCurveTo(c5.x, c5.y, c6.x, c6.y, p3.x, p3.y);
      this.bezierCurveTo(c7.x, c7.y, c8.x, c8.y, p0.x, p0.y);
    };
  }
}

export async function renderBoardToSvg({
  bounds,
  padding = 48,
  background = '#ffffff',
  clipRect = null,
  hideFrames = false,
}) {
  const module = await import('canvas2svg');
  const C2S = module.default || module;
  const width = Math.max(1, Math.ceil(bounds.w + padding * 2));
  const height = Math.max(1, Math.ceil(bounds.h + padding * 2));
  const g = new C2S(width, height);
  patchSvgContext(g);
  g.fillStyle = background;
  g.fillRect(0, 0, width, height);
  g.translate(-bounds.x + padding, -bounds.y + padding);
  if (clipRect) {
    g.save();
    g.beginPath();
    g.rect(clipRect.x, clipRect.y, clipRect.w, clipRect.h);
    g.clip();
  }
  renderZoom = 1;
  drawBoardContent(g, { cull: null, forExport: true, hideFrames });
  if (clipRect) g.restore();
  const svg = g.getSerializedSvg(true).replace(/font-weight="600"/g, 'font-weight="700"');
  return { svg, width, height };
}
