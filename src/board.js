/* Board model: object factories, geometry, hit-testing and connector routing.
   Everything here is pure-ish: it reads/writes the shared state but never
   touches the DOM or the canvas. */

import {
  state,
  newObjectId,
  newConnectorId,
  newGroupId,
  getObject,
  selectedObjects,
  selectedConnectors,
  syncIdCounters,
} from './state.js';
import { clamp, deepClone, on } from './lib.js';
import { normalizeDegrees, rotatePoint, rotateVector } from './geometry.js';
import { measureSingleLine, fontFor, textBlockHeight, FONT_FAMILIES } from './text-layout.js';
import { sanitizeRichHtml, layoutRichText } from './rich-text.js';

export const TEXT_PLACEHOLDERS = {
  sticky: 'New idea',
  text: 'Type something',
  shape: 'Type something',
};

export const STICKY_FILLS = [
  '#FFED75',
  '#FFD8A8',
  '#FFC9C9',
  '#FFC9DE',
  '#D9C2FF',
  '#BFDFFF',
  '#C4EFC8',
  '#E6E6EA',
];

export const SHAPE_FILLS = [
  '#FFFFFF',
  '#FFF9B1',
  '#FFD8A8',
  '#FFC9DE',
  '#D9C2FF',
  '#BFDFFF',
  '#C4EFC8',
  '#E6E6EA',
  '#1A1A1A',
];

export const INK_COLORS = [
  '#1A1A1A',
  '#5B5B6B',
  '#FFFFFF',
  '#4262FF',
  '#E5484D',
  '#F59E0B',
  '#12A594',
  '#8B5CF6',
];

export const FONT_SIZES = [12, 16, 24, 36];
export const FONT_SIZE_LABELS = ['S', 'M', 'L', 'XL'];

export const SHAPE_KINDS = [
  { kind: 'rect', label: 'Rectangle', icon: 'square' },
  { kind: 'round', label: 'Rounded rectangle', icon: 'square-round' },
  { kind: 'ellipse', label: 'Circle', icon: 'circle' },
  { kind: 'triangle', label: 'Triangle', icon: 'triangle' },
  { kind: 'diamond', label: 'Diamond', icon: 'diamond' },
  { kind: 'star', label: 'Star', icon: 'star' },
  { kind: 'pentagon', label: 'Pentagon', icon: 'pentagon' },
  { kind: 'hexagon', label: 'Hexagon', icon: 'hexagon' },
  { kind: 'octagon', label: 'Octagon', icon: 'octagon' },
  { kind: 'parallelogram', label: 'Parallelogram', icon: 'shapes' },
  { kind: 'trapezoid', label: 'Trapezoid', icon: 'shapes' },
  { kind: 'pill', label: 'Pill', icon: 'pill' },
  { kind: 'speech', label: 'Speech bubble', icon: 'speech' },
  { kind: 'cylinder', label: 'Cylinder', icon: 'cylinder' },
  { kind: 'cloud', label: 'Cloud', icon: 'cloud' },
  { kind: 'cross', label: 'Cross', icon: 'cross' },
  { kind: 'chevron', label: 'Chevron', icon: 'chevron' },
  { kind: 'document', label: 'Document', icon: 'document' },
  { kind: 'brace', label: 'Bracket', icon: 'brace' },
  { kind: 'banner', label: 'Banner', icon: 'shapes' },
  { kind: 'note', label: 'Note', icon: 'sticky-note' },
  { kind: 'heart', label: 'Heart', icon: 'shapes' },
  { kind: 'shield', label: 'Shield', icon: 'shapes' },
  { kind: 'lightning', label: 'Lightning', icon: 'shapes' },
  { kind: 'block-arrow-right', label: 'Block arrow right', icon: 'arrow-up-right' },
  { kind: 'block-arrow-left', label: 'Block arrow left', icon: 'minus' },
  { kind: 'double-arrow', label: 'Double arrow', icon: 'shapes' },
  { kind: 'arrow', label: 'Arrow', icon: 'arrow-up-right' },
  { kind: 'line', label: 'Line', icon: 'minus' },
];

export const STICKY_SIZE = 200;
export const SHAPE_SIZE = { w: 180, h: 120 };
export const FRAME_SIZE = { w: 800, h: 560 };

const MIN_SIZES = {
  sticky: 80,
  text: 60,
  image: 40,
  shape: 24,
  frame: 100,
  line: 12,
  table: 80,
  poll: 160,
  kanban: 240,
  card: 140,
  mindmap: 220,
  file: 80,
};

/* -------------------------------------------------------------------------- */
/* Factories                                                                  */
/* -------------------------------------------------------------------------- */

export function createSticky(x, y, opts = {}) {
  const preset = state.presets.sticky;
  const obj = {
    id: newObjectId(),
    type: 'sticky',
    x: x - STICKY_SIZE / 2,
    y: y - STICKY_SIZE / 2,
    w: STICKY_SIZE,
    h: STICKY_SIZE,
    text: '',
    rich: '',
    fill: opts.fill || preset.fill,
    textColor: opts.textColor || preset.textColor,
    fontSize: opts.fontSize || preset.fontSize,
    align: opts.align || preset.align,
    fontFamily: 'sans',
    lineHeight: 1.35,
    tags: [],
  };
  return withFrameMembership(obj);
}

export function createShape(kind, x, y, w = SHAPE_SIZE.w, h = SHAPE_SIZE.h, opts = {}) {
  const preset = state.presets.shape;
  const obj = {
    id: newObjectId(),
    type: 'shape',
    kind,
    x,
    y,
    w,
    h,
    fill: opts.fill ?? preset.fill,
    fillGradient: opts.fillGradient ? safeGradient(opts.fillGradient) : null,
    stroke: opts.stroke ?? preset.stroke,
    strokeWidth: opts.strokeWidth ?? preset.strokeWidth,
    text: '',
    rich: '',
    textColor: opts.textColor ?? preset.textColor,
    textColorCustom: Boolean(opts.textColorCustom ?? opts.textColor),
    fontSize: opts.fontSize ?? preset.fontSize,
    align: 'center',
    bold: false,
    italic: false,
    dash: false,
    fontFamily: 'sans',
    lineHeight: 1.35,
  };
  return withFrameMembership(obj);
}

export function createText(x, y, opts = {}) {
  const preset = state.presets.text;
  const obj = {
    id: newObjectId(),
    type: 'text',
    x,
    y,
    w: opts.w || 260,
    text: opts.text || '',
    rich: '',
    color: opts.color || preset.color,
    colorCustom: Boolean(opts.colorCustom ?? opts.color),
    fontSize: opts.fontSize || preset.fontSize,
    bold: opts.bold ?? preset.bold,
    italic: opts.italic ?? preset.italic,
    align: opts.align || preset.align,
    fontFamily: 'sans',
    lineHeight: 1.35,
  };
  return withFrameMembership(obj);
}

export function createTable(x, y, rows = 3, cols = 3, opts = {}) {
  const rowCount = Math.max(1, Math.min(40, Math.round(rows)));
  const colCount = Math.max(1, Math.min(12, Math.round(cols)));
  const width = opts.w || 480;
  const height = opts.h || 240;
  const cells = Array.from({ length: rowCount }, (_, r) =>
    Array.from({ length: colCount }, (_, c) => (r === 0 && opts.header !== false ? `Column ${c + 1}` : '')),
  );
  const obj = {
    id: newObjectId(),
    type: 'table',
    x: x - width / 2,
    y: y - height / 2,
    w: width,
    h: height,
    rows: rowCount,
    cols: colCount,
    cells,
    header: opts.header !== false,
    headerBold: opts.headerBold !== false,
    striped: Boolean(opts.striped),
    align: ['left', 'center', 'right'].includes(opts.align) ? opts.align : 'left',
    colWidths: Array.from({ length: colCount }, () => 1),
    merges: Array.isArray(opts.merges) ? opts.merges : [],
    fill: opts.fill || '#FFFFFF',
    headerFill: opts.headerFill || '#EEF4FF',
    stroke: opts.stroke || '#D9D9E0',
    textColor: opts.textColor || '#1A1A1A',
    fontSize: opts.fontSize || 14,
  };
  return withFrameMembership(obj);
}

export function createLine(x1, y1, x2, y2, opts = {}) {
  const obj = {
    id: newObjectId(),
    type: 'line',
    x1,
    y1,
    x2,
    y2,
    color: opts.color || state.presets.shape.stroke,
    width: opts.width ?? state.presets.shape.strokeWidth,
    arrowStart: opts.arrowStart ?? false,
    arrowEnd: opts.arrowEnd ?? true,
    dash: opts.dash ?? false,
  };
  return withFrameMembership(obj);
}

export function createFrame(x, y, w, h, name) {
  const frameCount = state.objects.filter((o) => o.type === 'frame').length;
  return {
    id: newObjectId(),
    type: 'frame',
    x,
    y,
    w,
    h,
    name: name || `Frame ${frameCount + 1}`,
    fill: 'transparent',
  };
}

export function createImage({ x, y, w, h, src, name = 'Image', naturalW = w, naturalH = h }) {
  const obj = {
    id: newObjectId(),
    type: 'image',
    x,
    y,
    w,
    h,
    src,
    name,
    naturalW,
    naturalH,
    crop: null,
    fit: 'cover',
    aspectLocked: false,
  };
  return withFrameMembership(obj);
}

export function createStroke(points, opts = {}) {
  const obj = {
    id: newObjectId(),
    type: 'stroke',
    points: points.map((p) => {
      const point = { x: p.x, y: p.y };
      if (Number.isFinite(p.p)) point.p = clamp(p.p, 0, 1);
      return point;
    }),
    color: opts.color || state.presets.stroke.color,
    width: opts.width ?? state.presets.stroke.width,
    opacity: opts.opacity ?? 1,
    mode: opts.mode || 'pen',
    pressure: Boolean(opts.pressure),
  };
  return withFrameMembership(obj);
}

export function createComment(x, y, text = '') {
  return {
    id: newObjectId(),
    type: 'comment',
    x: x - 17,
    y: y - 17,
    w: 34,
    h: 34,
    text: String(text || ''),
    author: 'You',
    replies: [],
    resolved: false,
    createdAt: Date.now(),
  };
}

export function createSticker(emoji, x, y, size = 88) {
  return withFrameMembership({
    id: newObjectId(),
    type: 'sticker',
    x: x - size / 2,
    y: y - size / 2,
    w: size,
    h: size,
    emoji: String(emoji || '⭐'),
  });
}

export function createEmbed({ x, y, w = 420, h = 240, url, title = 'Embed', preview = '' }) {
  return withFrameMembership({
    id: newObjectId(),
    type: 'embed',
    x,
    y,
    w,
    h,
    url: String(url || ''),
    title: String(title || 'Embed'),
    preview: typeof preview === 'string' && preview.startsWith('data:image/') ? preview : '',
  });
}

export function createFileAttachment({ x, y, name, mime, size, data, w = 280, h = 108 }) {
  return withFrameMembership({
    id: newObjectId(),
    type: 'file',
    x,
    y,
    w,
    h,
    name: String(name || 'Attachment').slice(0, 160),
    mime: String(mime || 'application/octet-stream').slice(0, 120),
    size: Math.max(0, Math.round(Number(size) || 0)),
    data: typeof data === 'string' && data.startsWith('data:') ? data : '',
  });
}

export function createConnector(fromId, toId, opts = {}) {
  const preset = state.presets.connector;
  return {
    id: newConnectorId(),
    from: fromId,
    to: toId,
    fromSide: opts.fromSide || 'auto',
    toSide: opts.toSide || 'auto',
    color: opts.color || preset.color,
    width: opts.width ?? preset.width,
    dashed: opts.dashed ?? preset.dashed,
    arrowStart: false,
    arrowEnd: true,
    routing: opts.routing || 'curved',
    label: opts.label || '',
    labelOffset: opts.labelOffset && Number.isFinite(opts.labelOffset.x) && Number.isFinite(opts.labelOffset.y)
      ? { x: opts.labelOffset.x, y: opts.labelOffset.y }
      : null,
    waypoints: Array.isArray(opts.waypoints) ? opts.waypoints.map((p) => ({ x: p.x, y: p.y })) : [],
  };
}

/* -------------------------------------------------------------------------- */
/* Geometry                                                                   */
/* -------------------------------------------------------------------------- */

export function objectBounds(obj) {
  const local = localBounds(obj);
  if (!local) return local;
  const rotation = obj.rotation || 0;
  if (!rotation || !supportsRotation(obj)) return local;
  const cx = local.x + local.w / 2;
  const cy = local.y + local.h / 2;
  const corners = [
    rotatePoint(local.x, local.y, cx, cy, rotation),
    rotatePoint(local.x + local.w, local.y, cx, cy, rotation),
    rotatePoint(local.x + local.w, local.y + local.h, cx, cy, rotation),
    rotatePoint(local.x, local.y + local.h, cx, cy, rotation),
  ];
  return unionBounds(corners.map((p) => ({ x: p.x, y: p.y, w: 0, h: 0 })));
}

/** Unrotated, content-local bounds. */
export function localBounds(obj) {
  if (!obj) return null;
  if (obj.type === 'stroke') {
    if (!obj.points || obj.points.length === 0) return { x: obj.x || 0, y: obj.y || 0, w: 0, h: 0 };
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of obj.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    const pad = obj.width / 2 + 2;
    return { x: minX - pad, y: minY - pad, w: maxX - minX + pad * 2, h: maxY - minY + pad * 2 };
  }
  if (obj.type === 'line') {
    const pad = Math.max(8, obj.width / 2 + 8);
    const x = Math.min(obj.x1, obj.x2);
    const y = Math.min(obj.y1, obj.y2);
    return {
      x: x - pad,
      y: y - pad,
      w: Math.abs(obj.x2 - obj.x1) + pad * 2,
      h: Math.abs(obj.y2 - obj.y1) + pad * 2,
    };
  }
  if (obj.type === 'text') {
    const family = obj.fontFamily || 'sans';
    const ratio = obj.lineHeight || 1.35;
    const height = obj.rich
      ? layoutRichText(obj.rich, Math.max(20, obj.w - 12), {
          fontSize: obj.fontSize,
          bold: obj.bold,
          italic: obj.italic,
          family,
          lineHeightRatio: ratio,
        }).height + 12
      : textBlockHeight(obj.text, obj.w, obj.fontSize, obj.bold, obj.italic, family, ratio);
    return {
      x: obj.x,
      y: obj.y,
      w: obj.w,
      h: height,
    };
  }
  return {
    x: Math.min(obj.x, obj.x + obj.w),
    y: Math.min(obj.y, obj.y + obj.h),
    w: Math.abs(obj.w),
    h: Math.abs(obj.h),
  };
}

export function supportsRotation(obj) {
  return Boolean(obj && ['sticky', 'text', 'shape', 'image', 'sticker', 'frame', 'table', 'poll', 'kanban', 'card', 'mindmap', 'file', 'embed'].includes(obj.type));
}

export function objectCorners(obj) {
  const b = localBounds(obj);
  if (!b) return [];
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const rotation = supportsRotation(obj) ? obj.rotation || 0 : 0;
  return [
    rotatePoint(b.x, b.y, cx, cy, rotation),
    rotatePoint(b.x + b.w, b.y, cx, cy, rotation),
    rotatePoint(b.x + b.w, b.y + b.h, cx, cy, rotation),
    rotatePoint(b.x, b.y + b.h, cx, cy, rotation),
  ];
}

export function worldToLocal(obj, wx, wy) {
  const b = localBounds(obj);
  if (!b) return { x: wx, y: wy };
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const rotation = supportsRotation(obj) ? obj.rotation || 0 : 0;
  return rotatePoint(wx, wy, cx, cy, -rotation);
}

export function localToWorld(obj, lx, ly) {
  const b = localBounds(obj);
  if (!b) return { x: lx, y: ly };
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const rotation = supportsRotation(obj) ? obj.rotation || 0 : 0;
  return rotatePoint(lx, ly, cx, cy, rotation);
}

export function unionBounds(list) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of list) {
    if (!b) continue;
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.w > maxX) maxX = b.x + b.w;
    if (b.y + b.h > maxY) maxY = b.y + b.h;
  }
  if (!Number.isFinite(minX)) return null;
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export function selectionBounds() {
  const list = selectedObjects().map(objectBounds);
  for (const conn of selectedConnectors()) {
    const route = connectorRoute(conn);
    if (route) list.push(connectorBounds(route));
  }
  return unionBounds(list);
}

export function contentBounds() {
  const list = state.objects.map(objectBounds);
  for (const conn of state.connectors) {
    const route = connectorRoute(conn);
    if (route) list.push(connectorBounds(route));
  }
  return unionBounds(list);
}

export function boundsIntersect(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function boundsContain(outer, inner) {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.w <= outer.x + outer.w &&
    inner.y + inner.h <= outer.y + outer.h
  );
}

export function inflateBounds(b, amount) {
  return { x: b.x - amount, y: b.y - amount, w: b.w + amount * 2, h: b.h + amount * 2 };
}

export function normalizeRect(x, y, w, h) {
  return {
    x: Math.min(x, x + w),
    y: Math.min(y, y + h),
    w: Math.abs(w),
    h: Math.abs(h),
  };
}

export function objectCenter(obj) {
  const b = localBounds(obj);
  return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
}

/* -------------------------------------------------------------------------- */
/* Poll layout (shared by renderer and interaction hit-testing)               */
/* -------------------------------------------------------------------------- */

export function pollMetrics(poll) {
  const pad = 18;
  const titleBox = { x: poll.x + pad, y: poll.y + 14, w: Math.max(40, poll.w - pad * 2), h: 48 };
  const optionsTop = poll.y + 74;
  const count = Math.max(1, poll.options?.length || 1);
  const available = Math.max(24, poll.h - 90);
  const gap = 7;
  const rowH = Math.max(22, Math.min(42, (available - (count - 1) * gap) / count));
  return { pad, titleBox, optionsTop, rowH, gap };
}

export const MINDMAP_COLORS = ['#4262FF', '#F97316', '#14B8A6', '#EC4899', '#8B5CF6', '#EAB308', '#0EA5E9', '#22C55E'];

/** Normalised branches + node geometry shared by the renderer and the inline editor. */
export function mindmapLayout(map) {
  const branches = (map.branches || []).slice(0, 8).map((branch) => ({
    text: String(typeof branch === 'string' ? branch : branch?.text || ''),
    children: Array.isArray(branch?.children)
      ? branch.children.map((child) => String(typeof child === 'string' ? child : child?.text || '')).filter(Boolean).slice(0, 6)
      : [],
  }));
  const cx = map.x + map.w / 2;
  const cy = map.y + map.h / 2;
  const centerW = Math.min(240, Math.max(140, map.w * 0.32));
  const centerH = 64;
  const bubbleW = Math.min(180, Math.max(110, map.w * 0.22));
  const bubbleH = 56;
  const radiusX = Math.max(20, (map.w - bubbleW) / 2 - 10);
  const radiusY = Math.max(20, (map.h - bubbleH) / 2 - 10);
  const childW = Math.min(124, Math.max(86, bubbleW * 0.7));
  const childH = 34;

  const nodes = branches.map((branch, i) => {
    const angle = branches.length === 1 ? 0 : -Math.PI / 2 + (i * Math.PI * 2) / branches.length;
    const px = cx + Math.cos(angle) * radiusX;
    const py = cy + Math.sin(angle) * radiusY;
    const outX = Math.cos(angle);
    const outY = Math.sin(angle);
    const children = branch.children.map((text, childIndex) => {
      const spread = (childIndex - (branch.children.length - 1) / 2) * 40;
      const rawX = px + outX * (bubbleW * 0.72) - outY * spread;
      const rawY = py + outY * (bubbleH * 0.72) + outX * spread;
      const left = Math.max(map.x + 4, Math.min(map.x + map.w - childW - 4, rawX - childW / 2));
      const top = Math.max(map.y + 4, Math.min(map.y + map.h - childH - 4, rawY - childH / 2));
      return {
        index: childIndex,
        text,
        x: left,
        y: top,
        w: childW,
        h: childH,
        cx: left + childW / 2,
        cy: top + childH / 2,
      };
    });
    return {
      index: i,
      branch,
      text: branch.text,
      children,
      angle,
      color: MINDMAP_COLORS[i % MINDMAP_COLORS.length],
      x: px - bubbleW / 2,
      y: py - bubbleH / 2,
      w: bubbleW,
      h: bubbleH,
      cx: px,
      cy: py,
    };
  });

  return {
    branches,
    nodes,
    cx,
    cy,
    center: { x: cx - centerW / 2, y: cy - centerH / 2, w: centerW, h: centerH },
    bubbleW,
    bubbleH,
  };
}

export function pollOptionAt(poll, x, y) {
  if (!poll || poll.type !== 'poll') return -1;
  const { pad, optionsTop, rowH, gap } = pollMetrics(poll);
  if (x < poll.x + pad || x > poll.x + poll.w - pad) return -1;
  const count = poll.options?.length || 0;
  for (let i = 0; i < count; i += 1) {
    const top = optionsTop + i * (rowH + gap);
    if (y >= top && y <= top + rowH) return i;
  }
  return -1;
}

/** Topmost frame containing a point, optionally skipping a frame and its descendants. */
export function frameAtPoint(x, y, excludeFrame = null) {
  for (let i = state.objects.length - 1; i >= 0; i -= 1) {
    const frame = state.objects[i];
    if (frame.type !== 'frame') continue;
    if (excludeFrame) {
      if (frame.id === excludeFrame.id) continue;
      if (frameChainHas(frame, excludeFrame.id)) continue;
    }
    if (x >= frame.x && x <= frame.x + frame.w && y >= frame.y && y <= frame.y + frame.h) {
      return frame;
    }
  }
  return null;
}

function frameChainHas(frame, ancestorId) {
  let current = frame;
  const seen = new Set();
  while (current?.frameId) {
    if (seen.has(current.frameId)) return false;
    seen.add(current.frameId);
    if (current.frameId === ancestorId) return true;
    current = getObject(current.frameId);
  }
  return false;
}

/**
 * Maintain explicit frame membership. Geometry alone is ambiguous when two
 * frames overlap (e.g. a duplicated frame sitting on top of the original).
 */
export function assignFrameMembership(obj) {
  if (!obj) return;
  if (obj.type === 'frame') {
    const center = { x: obj.x + obj.w / 2, y: obj.y + obj.h / 2 };
    const parent = frameAtPoint(center.x, center.y, obj);
    if (parent) obj.frameId = parent.id;
    else delete obj.frameId;
    return;
  }
  const center = objectCenter(obj);
  const frame = frameAtPoint(center.x, center.y);
  if (frame) obj.frameId = frame.id;
  else delete obj.frameId;
}

function withFrameMembership(obj) {
  assignFrameMembership(obj);
  return obj;
}

/** Adopt everything currently sitting inside a newly created frame. */
export function assignObjectsToFrame(frame) {
  for (const obj of state.objects) {
    if (obj === frame) continue;
    if (obj.type === 'frame' && frameChainHas(obj, frame.id)) continue;
    const center = obj.type === 'frame'
      ? { x: obj.x + obj.w / 2, y: obj.y + obj.h / 2 }
      : objectCenter(obj);
    if (
      center.x >= frame.x &&
      center.x <= frame.x + frame.w &&
      center.y >= frame.y &&
      center.y <= frame.y + frame.h
    ) {
      obj.frameId = frame.id;
    }
  }
}

export function frameLabelRect(obj) {
  const name = obj.name || 'Frame';
  const font = fontFor({ fontSize: 12, bold: true });
  const width = measureSingleLine(name, font) + 18;
  return { x: obj.x, y: obj.y - 26, w: Math.max(44, width), h: 20 };
}

/* -------------------------------------------------------------------------- */
/* Connectors                                                                 */
/* -------------------------------------------------------------------------- */

export function anchorPoint(b, side) {
  switch (side) {
    case 'left':
      return { x: b.x, y: b.y + b.h / 2 };
    case 'right':
      return { x: b.x + b.w, y: b.y + b.h / 2 };
    case 'top':
      return { x: b.x + b.w / 2, y: b.y };
    default:
      return { x: b.x + b.w / 2, y: b.y + b.h };
  }
}

export function sideNormal(side) {
  switch (side) {
    case 'left':
      return { x: -1, y: 0 };
    case 'right':
      return { x: 1, y: 0 };
    case 'top':
      return { x: 0, y: -1 };
    default:
      return { x: 0, y: 1 };
  }
}

function chooseSide(from, to) {
  const ac = { x: from.x + from.w / 2, y: from.y + from.h / 2 };
  const bc = { x: to.x + to.w / 2, y: to.y + to.h / 2 };
  const dx = bc.x - ac.x;
  const dy = bc.y - ac.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'right' : 'left';
  return dy >= 0 ? 'bottom' : 'top';
}

/** Anchors a connector to a side of an object, including its rotation. */
export function anchorForObject(obj, side) {
  const b = localBounds(obj);
  const p = anchorPoint(b, side);
  const center = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  const rotation = supportsRotation(obj) ? obj.rotation || 0 : 0;
  const point = rotatePoint(p.x, p.y, center.x, center.y, rotation);
  const normal = rotateVector(sideNormal(side).x, sideNormal(side).y, rotation);
  return { x: point.x, y: point.y, nx: normal.x, ny: normal.y, side };
}

export function attachPointsFor(obj) {
  const b = localBounds(obj);
  return attachPoints(b).map((point) => {
    if (!supportsRotation(obj) || !obj.rotation) return point;
    const center = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    const p = rotatePoint(point.x, point.y, center.x, center.y, obj.rotation);
    return { side: point.side, x: p.x, y: p.y };
  });
}

export function connectorRoute(conn) {
  const from = getObject(conn.from);
  const to = getObject(conn.to);
  if (!from || !to) return null;

  const a = objectBounds(from);
  const b = objectBounds(to);
  const aSide = conn.fromSide && conn.fromSide !== 'auto' ? conn.fromSide : chooseSide(a, b);
  const bSide = conn.toSide && conn.toSide !== 'auto' ? conn.toSide : chooseSide(b, a);

  const aAnchor = anchorForObject(from, aSide);
  const bAnchor = anchorForObject(to, bSide);
  const p1 = { x: aAnchor.x, y: aAnchor.y };
  const p2 = { x: bAnchor.x, y: bAnchor.y };
  const waypoints = Array.isArray(conn.waypoints)
    ? conn.waypoints.filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))
    : [];
  const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const off = clamp(dist * 0.42, 22, 280);

  if (waypoints.length) {
    const raw = [p1, ...waypoints, p2];
    let points = raw;
    if (conn.routing === 'orthogonal') {
      points = orthogonalThrough(raw);
    }
    return { p1, p2, points, routing: conn.routing, aSide, bSide, waypoints };
  }

  if (conn.routing === 'straight') {
    return {
      p1,
      p2,
      c1: { x: p1.x + (p2.x - p1.x) / 3, y: p1.y + (p2.y - p1.y) / 3 },
      c2: { x: p1.x + ((p2.x - p1.x) * 2) / 3, y: p1.y + ((p2.y - p1.y) * 2) / 3 },
      points: [p1, p2],
      aSide,
      bSide,
    };
  }

  if (conn.routing === 'orthogonal') {
    const pad = 24;
    let points;
    const horizontalA = aSide === 'left' || aSide === 'right';
    const horizontalB = bSide === 'left' || bSide === 'right';
    if (horizontalA && horizontalB) {
      const midX = (p1.x + p2.x) / 2;
      points = [p1, { x: midX, y: p1.y }, { x: midX, y: p2.y }, p2];
    } else if (!horizontalA && !horizontalB) {
      const midY = (p1.y + p2.y) / 2;
      points = [p1, { x: p1.x, y: midY }, { x: p2.x, y: midY }, p2];
    } else if (horizontalA) {
      points = [p1, { x: p1.x + aAnchor.nx * pad, y: p1.y }, { x: p1.x + aAnchor.nx * pad, y: p2.y }, p2];
    } else {
      points = [p1, { x: p1.x, y: p1.y + aAnchor.ny * pad }, { x: p2.x, y: p1.y + aAnchor.ny * pad }, p2];
    }
    return { p1, p2, points, routing: 'orthogonal', aSide, bSide };
  }

  return {
    p1,
    p2,
    c1: { x: p1.x + aAnchor.nx * off, y: p1.y + aAnchor.ny * off },
    c2: { x: p2.x + bAnchor.nx * off, y: p2.y + bAnchor.ny * off },
    aSide,
    bSide,
  };
}

/** Turns a polyline into a right-angled path, inserting one elbow per segment. */
function orthogonalThrough(points) {
  const out = [points[0]];
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    if (Math.abs(a.x - b.x) > 0.5 && Math.abs(a.y - b.y) > 0.5) {
      out.push({ x: b.x, y: a.y });
    }
    out.push(b);
  }
  return out;
}

/** Draggable handles for a connector: existing waypoints plus "add" midpoints. */
export function connectorHandles(conn) {
  const route = connectorRoute(conn);
  if (!route) return { waypoints: [], adds: [] };
  const waypoints = (conn.waypoints || []).map((p, index) => ({ index, x: p.x, y: p.y }));
  const adds = [];
  if (route.points) {
    for (let i = 1; i < route.points.length; i += 1) {
      const a = route.points[i - 1];
      const b = route.points[i];
      adds.push({ index: i - 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    }
  } else {
    const p = connectorLabelPoint(route);
    adds.push({ index: 0, x: p.x, y: p.y });
  }
  return { waypoints, adds };
}

export function attachPoints(bounds) {
  return [
    { side: 'top', x: bounds.x + bounds.w / 2, y: bounds.y },
    { side: 'right', x: bounds.x + bounds.w, y: bounds.y + bounds.h / 2 },
    { side: 'bottom', x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h },
    { side: 'left', x: bounds.x, y: bounds.y + bounds.h / 2 },
  ];
}

export function bezierPoint(p0, c1, c2, p3, t) {
  const mt = 1 - t;
  const a = mt * mt * mt;
  const b = 3 * mt * mt * t;
  const c = 3 * mt * t * t;
  const d = t * t * t;
  return {
    x: a * p0.x + b * c1.x + c * c2.x + d * p3.x,
    y: a * p0.y + b * c1.y + c * c2.y + d * p3.y,
  };
}

export function connectorBounds(route) {
  if (route.points) {
    const pts = route.points.map((p) => ({ x: p.x - 6, y: p.y - 6, w: 12, h: 12 }));
    return unionBounds(pts);
  }
  const pts = [];
  for (let i = 0; i <= 20; i += 1) {
    pts.push(bezierPoint(route.p1, route.c1, route.c2, route.p2, i / 20));
  }
  return unionBounds(pts.map((p) => ({ x: p.x - 6, y: p.y - 6, w: 12, h: 12 })));
}

export function connectorDistance(route, x, y) {
  if (route.points) {
    let best = Infinity;
    for (let i = 1; i < route.points.length; i += 1) {
      const a = route.points[i - 1];
      const b = route.points[i];
      best = Math.min(best, distanceToSegment(x, y, a.x, a.y, b.x, b.y));
    }
    return best;
  }
  let best = Infinity;
  let prev = route.p1;
  for (let i = 1; i <= 24; i += 1) {
    const pt = bezierPoint(route.p1, route.c1, route.c2, route.p2, i / 24);
    best = Math.min(best, distanceToSegment(x, y, prev.x, prev.y, pt.x, pt.y));
    prev = pt;
  }
  return best;
}

export function connectorLabelPoint(route) {
  if (route.points) {
    let total = 0;
    const lengths = [];
    for (let i = 1; i < route.points.length; i += 1) {
      const a = route.points[i - 1];
      const b = route.points[i];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      lengths.push(len);
      total += len;
    }
    let target = total / 2;
    for (let i = 0; i < lengths.length; i += 1) {
      if (target <= lengths[i]) {
        const a = route.points[i];
        const b = route.points[i + 1];
        const t = lengths[i] ? target / lengths[i] : 0;
        return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      }
      target -= lengths[i];
    }
    return route.p2;
  }
  return bezierPoint(route.p1, route.c1, route.c2, route.p2, 0.5);
}

export function connectorLabelBox(conn) {
  const route = connectorRoute(conn);
  if (!route || !conn.label) return null;
  const source = connectorLabelPoint(route);
  const point = conn.labelOffset
    ? { x: source.x + conn.labelOffset.x, y: source.y + conn.labelOffset.y }
    : { x: source.x, y: source.y - 14 / (state.camera.zoom || 1) };
  const font = fontFor({ fontSize: 12, bold: false });
  const width = Math.max(28, measureSingleLine(conn.label, font) + 16);
  const height = 20;
  return {
    x: point.x - width / 2,
    y: point.y - height / 2,
    w: width,
    h: height,
    anchor: source,
  };
}

export function distanceToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq ? ((px - x1) * dx + (py - y1) * dy) / lenSq : 0;
  t = clamp(t, 0, 1);
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/* -------------------------------------------------------------------------- */
/* Spatial index (uniform grid)                                               */
/* -------------------------------------------------------------------------- */

const SPATIAL_CELL = 512;
let spatialIndex = null;

on('change', () => {
  spatialIndex = null;
});
on('history', () => {
  spatialIndex = null;
});

function ensureSpatial() {
  if (spatialIndex) return spatialIndex;
  const cells = new Map();
  const items = [];
  const byId = new Map();
  state.objects.forEach((obj, index) => {
    if (obj.hidden) return;
    const bounds = objectBounds(obj);
    if (!bounds) return;
    const entry = { obj, index, bounds };
    items.push(entry);
    byId.set(obj.id, entry);
    const x0 = Math.floor(bounds.x / SPATIAL_CELL);
    const y0 = Math.floor(bounds.y / SPATIAL_CELL);
    const x1 = Math.floor((bounds.x + bounds.w) / SPATIAL_CELL);
    const y1 = Math.floor((bounds.y + bounds.h) / SPATIAL_CELL);
    for (let cx = x0; cx <= x1; cx += 1) {
      for (let cy = y0; cy <= y1; cy += 1) {
        const key = `${cx},${cy}`;
        let bucket = cells.get(key);
        if (!bucket) {
          bucket = [];
          cells.set(key, bucket);
        }
        bucket.push(entry);
      }
    }
  });
  spatialIndex = { cells, items, byId };
  return spatialIndex;
}

export function querySpatial(x, y, w, h) {
  const index = ensureSpatial();
  const found = new Map();
  const x0 = Math.floor(x / SPATIAL_CELL);
  const y0 = Math.floor(y / SPATIAL_CELL);
  const x1 = Math.floor((x + w) / SPATIAL_CELL);
  const y1 = Math.floor((y + h) / SPATIAL_CELL);
  for (let cx = x0; cx <= x1; cx += 1) {
    for (let cy = y0; cy <= y1; cy += 1) {
      const bucket = index.cells.get(`${cx},${cy}`);
      if (!bucket) continue;
      for (const entry of bucket) {
        if (!found.has(entry.obj.id)) found.set(entry.obj.id, entry);
      }
    }
  }
  return [...found.values()];
}

export function invalidateSpatial() {
  spatialIndex = null;
}

/* -------------------------------------------------------------------------- */
/* Hit testing                                                                */
/* -------------------------------------------------------------------------- */

export function hitTest(wx, wy, { tolerance = 5, includeFrames = true } = {}) {
  const zoom = state.camera.zoom || 1;
  const tol = tolerance / zoom;

  for (let i = state.connectors.length - 1; i >= 0; i -= 1) {
    const conn = state.connectors[i];
    const route = connectorRoute(conn);
    if (!route) continue;
    const hitPad = Math.max(6, conn.width / 2 + tol + 3);
    if (connectorDistance(route, wx, wy) <= hitPad) {
      return { kind: 'connector', id: conn.id, connector: conn };
    }
  }

  const pad = tol + 40 / zoom;
  const entries = querySpatial(wx - pad, wy - pad, pad * 2, pad * 2).sort(
    (a, b) => b.index - a.index,
  );
  for (const { obj } of entries) {
    if (obj.type === 'frame') {
      if (!includeFrames) continue;
      if (hitFrame(obj, wx, wy, tol)) return { kind: 'object', id: obj.id, object: obj };
      continue;
    }
    if (hitObject(obj, wx, wy, tol)) return { kind: 'object', id: obj.id, object: obj };
  }
  return null;
}

export function hitObject(obj, wx, wy, tol = 0) {
  const z = Math.max(0.05, state.camera.zoom || 1);
  const pad = tol + 2 / z;
  if (obj.type === 'stroke') {
    const radius = obj.width / 2 + pad + 2 / z;
    if (obj.points.length === 1) {
      return Math.hypot(obj.points[0].x - wx, obj.points[0].y - wy) <= radius;
    }
    for (let i = 1; i < obj.points.length; i += 1) {
      const p = obj.points[i - 1];
      const q = obj.points[i];
      if (distanceToSegment(wx, wy, p.x, p.y, q.x, q.y) <= radius) return true;
    }
    return false;
  }

  if (obj.type === 'line') {
    const radius = obj.width / 2 + pad + 4 / z;
    return distanceToSegment(wx, wy, obj.x1, obj.y1, obj.x2, obj.y2) <= radius;
  }

  const local = worldToLocal(obj, wx, wy);
  const b = localBounds(obj);
  return (
    local.x >= b.x - pad &&
    local.x <= b.x + b.w + pad &&
    local.y >= b.y - pad &&
    local.y <= b.y + b.h + pad
  );
}

function hitFrame(frame, wx, wy, tol) {
  const pad = tol + 3;
  let px = wx;
  let py = wy;
  if (frame.rotation) {
    const cx = frame.x + frame.w / 2;
    const cy = frame.y + frame.h / 2;
    const angle = (-frame.rotation * Math.PI) / 180;
    const dx = wx - cx;
    const dy = wy - cy;
    px = cx + dx * Math.cos(angle) - dy * Math.sin(angle);
    py = cy + dx * Math.sin(angle) + dy * Math.cos(angle);
  }
  const label = frameLabelRect(frame);
  if (px >= label.x - 2 && px <= label.x + label.w + 2 && py >= label.y - 2 && py <= label.y + label.h + 2) {
    return true;
  }
  const x1 = frame.x;
  const y1 = frame.y;
  const x2 = frame.x + frame.w;
  const y2 = frame.y + frame.h;
  return (
    distanceToSegment(px, py, x1, y1, x2, y1) <= pad ||
    distanceToSegment(px, py, x2, y1, x2, y2) <= pad ||
    distanceToSegment(px, py, x2, y2, x1, y2) <= pad ||
    distanceToSegment(px, py, x1, y2, x1, y1) <= pad
  );
}

/* -------------------------------------------------------------------------- */
/* Selection handles                                                          */
/* -------------------------------------------------------------------------- */

const ALL_HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const CORNER_HANDLES = ['nw', 'ne', 'se', 'sw'];
const TEXT_HANDLES = ['nw', 'ne', 'e', 'se', 'sw', 'w'];

export function getSelectionHandles() {
  const objs = selectedObjects().filter((obj) => !obj.hidden);
  if (objs.length === 0) return [];
  if (objs.some((obj) => obj.locked)) return [];
  if (objs.length === 1 && objs[0].type === 'line') {
    const line = objs[0];
    return [
      { name: 'p1', x: line.x1, y: line.y1 },
      { name: 'p2', x: line.x2, y: line.y2 },
    ];
  }
  if (objs.length === 1 && objs[0].type === 'stroke') return [];
  if (objs.length === 1 && objs[0].type === 'comment') return [];

  if (objs.length === 1) {
    const obj = objs[0];
    const b = localBounds(obj);
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    const names = obj.type === 'text' ? TEXT_HANDLES : ALL_HANDLES;
    return names.map((name) => {
      let x = cx;
      let y = cy;
      if (name.includes('n')) y = b.y;
      if (name.includes('s')) y = b.y + b.h;
      if (name.includes('w')) x = b.x;
      if (name.includes('e')) x = b.x + b.w;
      const p = rotatePoint(x, y, cx, cy, supportsRotation(obj) ? obj.rotation || 0 : 0);
      return { name, x: p.x, y: p.y };
    });
  }

  const bounds = selectionBounds();
  if (!bounds) return [];
  return CORNER_HANDLES.map((name) => {
    let x = bounds.x + bounds.w / 2;
    let y = bounds.y + bounds.h / 2;
    if (name.includes('n')) y = bounds.y;
    if (name.includes('s')) y = bounds.y + bounds.h;
    if (name.includes('w')) x = bounds.x;
    if (name.includes('e')) x = bounds.x + bounds.w;
    return { name, x, y };
  });
}

/** Rotation handle, positioned a constant screen distance above the top edge. */
export function getRotationHandle(zoom = 1) {
  const objs = selectedObjects().filter((obj) => !obj.hidden);
  if (!objs.length) return null;
  if (!objs.every((obj) => supportsRotation(obj) && !obj.locked)) return null;

  if (objs.length === 1) {
    const obj = objs[0];
    const b = localBounds(obj);
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    const top = rotatePoint(cx, b.y, cx, cy, obj.rotation || 0);
    const up = rotateVector(0, -1, obj.rotation || 0);
    return {
      x: top.x + up.x * (30 / zoom),
      y: top.y + up.y * (30 / zoom),
      topX: top.x,
      topY: top.y,
      centerX: cx,
      centerY: cy,
    };
  }

  const b = selectionBounds();
  if (!b) return null;
  return {
    x: b.x + b.w / 2,
    y: b.y - 30 / zoom,
    topX: b.x + b.w / 2,
    topY: b.y,
    centerX: b.x + b.w / 2,
    centerY: b.y + b.h / 2,
  };
}

export function minSizeFor(obj) {
  return MIN_SIZES[obj.type] || 40;
}

/* -------------------------------------------------------------------------- */
/* Board mutations                                                            */
/* -------------------------------------------------------------------------- */

export function addObject(obj) {
  state.objects.push(obj);
  invalidateSpatial();
  return obj;
}

export function addConnector(conn) {
  state.connectors.push(conn);
  return conn;
}

export function removeIds(ids) {
  const set = ids instanceof Set ? ids : new Set(ids);
  state.objects = state.objects.filter((obj) => !set.has(obj.id));
  invalidateSpatial();
  state.connectors = state.connectors.filter(
    (conn) => !set.has(conn.id) && !set.has(conn.from) && !set.has(conn.to),
  );

  // Remove deleted leaves from groups and prune empty groups all the way up.
  for (const group of state.groups) {
    group.childIds = group.childIds.filter((childId) => !set.has(childId));
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const group of [...state.groups]) {
      if (group.childIds.length > 0) continue;
      const parent = state.groups.find((g) => g.id === group.parentId);
      if (parent) parent.childIds = parent.childIds.filter((id) => id !== group.id);
      state.groups = state.groups.filter((g) => g.id !== group.id);
      changed = true;
    }
  }
  const groupIds = new Set(state.groups.map((group) => group.id));
  for (const obj of state.objects) {
    if (obj.groupId && !groupIds.has(obj.groupId)) delete obj.groupId;
  }

  const frameIds = new Set(state.objects.filter((obj) => obj.type === 'frame').map((obj) => obj.id));
  for (const obj of state.objects) {
    if (obj.frameId && !frameIds.has(obj.frameId)) delete obj.frameId;
  }
  for (const id of set) state.selection.delete(id);
}

export function deleteSelection() {
  if (state.selection.size === 0) return false;
  const ids = new Set();
  for (const id of state.selection) {
    const obj = getObject(id);
    if (!obj || obj.locked) continue;
    ids.add(id);
    if (obj.type === 'frame') {
      for (const child of frameChildren(obj)) {
        if (!child.locked) ids.add(child.id);
      }
    }
  }
  if (ids.size === 0) return false;
  removeIds(ids);
  state.selection.clear();
  return true;
}

export function moveObjects(objs, dx, dy) {
  for (const obj of objs) {
    if (obj.type === 'stroke') {
      for (const p of obj.points) {
        p.x += dx;
        p.y += dy;
      }
    } else if (obj.type === 'line') {
      obj.x1 += dx;
      obj.y1 += dy;
      obj.x2 += dx;
      obj.y2 += dy;
    } else {
      obj.x += dx;
      obj.y += dy;
    }
  }
}

export function duplicateItems(objects, connectors, offset = 24, groups = []) {
  const ox = typeof offset === 'number' ? offset : offset.x;
  const oy = typeof offset === 'number' ? offset : offset.y;
  const idMap = new Map();
  const groupIdMap = new Map();
  const copies = objects.map((obj) => {
    const copy = deepClone(obj);
    copy.id = newObjectId();
    idMap.set(obj.id, copy.id);
    if (copy.type === 'stroke') {
      for (const p of copy.points) {
        p.x += ox;
        p.y += oy;
      }
    } else if (copy.type === 'line') {
      copy.x1 += ox;
      copy.y1 += oy;
      copy.x2 += ox;
      copy.y2 += oy;
    } else {
      copy.x += ox;
      copy.y += oy;
    }
    if (copy.type === 'frame') copy.name = `${copy.name} copy`;
    return copy;
  });
  const groupCopies = groups.map((group) => {
    const copy = deepClone(group);
    copy.id = newGroupId();
    groupIdMap.set(group.id, copy.id);
    return copy;
  });
  for (let i = 0; i < groupCopies.length; i += 1) {
    const source = groups[i];
    const copy = groupCopies[i];
    copy.childIds = source.childIds
      .map((childId) => idMap.get(childId) || groupIdMap.get(childId))
      .filter(Boolean);
    copy.parentId = groupIdMap.get(source.parentId) || null;
    copy.name = source.name || 'Group';
    copy.locked = Boolean(source.locked);
    copy.hidden = Boolean(source.hidden);
  }
  for (let i = 0; i < copies.length; i += 1) {
    const source = objects[i];
    const copy = copies[i];
    if (source.groupId && groupIdMap.has(source.groupId)) {
      copy.groupId = groupIdMap.get(source.groupId);
    } else {
      delete copy.groupId;
    }
  }
  const connCopies = connectors
    .filter((conn) => idMap.has(conn.from) && idMap.has(conn.to))
    .map((conn) => {
      const copy = deepClone(conn);
      copy.id = newConnectorId();
      copy.from = idMap.get(conn.from);
      copy.to = idMap.get(conn.to);
      return copy;
    });

  // Frame membership must point at the copied frame, and children copied
  // without their frame become free-floating objects.
  const copiedFrameIds = new Set(objects.filter((obj) => obj.type === 'frame').map((obj) => obj.id));
  for (const copy of copies) {
    if (!copy.frameId) continue;
    if (copiedFrameIds.has(copy.frameId) && idMap.has(copy.frameId)) {
      copy.frameId = idMap.get(copy.frameId);
    } else {
      delete copy.frameId;
    }
  }

  const topGroups = groupCopies.filter((group) => !group.parentId).map((group) => group.id);
  const looseCopies = copies.filter((copy) => !copy.groupId).map((copy) => copy.id);
  return {
    copies,
    connCopies,
    groupCopies,
    ids: [...topGroups, ...looseCopies, ...connCopies.map((copy) => copy.id)],
  };
}

export function containsObject(frame, obj) {
  if (!frame || frame.type !== 'frame' || obj === frame || obj.type === 'frame') return false;
  const b = objectBounds(obj);
  const center = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  return (
    center.x >= frame.x &&
    center.x <= frame.x + frame.w &&
    center.y >= frame.y &&
    center.y <= frame.y + frame.h
  );
}

function frameContainsCenter(frame, obj) {
  if (!frame || frame.type !== 'frame' || obj === frame) return false;
  const center = obj.type === 'frame'
    ? { x: obj.x + obj.w / 2, y: obj.y + obj.h / 2 }
    : (() => {
        const b = objectBounds(obj);
        return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
      })();
  return (
    center.x >= frame.x &&
    center.x <= frame.x + frame.w &&
    center.y >= frame.y &&
    center.y <= frame.y + frame.h
  );
}

/** All descendants of a frame, including nested frames and their contents. */
export function frameChildren(frame) {
  const result = [];
  const seen = new Set();
  const add = (parent) => {
    for (const obj of state.objects) {
      if (obj === parent || obj.id === frame.id || seen.has(obj.id)) continue;
      const direct =
        obj.frameId === parent.id || (!obj.frameId && frameContainsCenter(parent, obj));
      if (!direct) continue;
      seen.add(obj.id);
      result.push(obj);
      if (obj.type === 'frame') add(obj);
    }
  };
  add(frame);
  return result;
}

export function selectionSignature() {
  return [...state.selection].sort().join(',');
}

export function bringSelectedToFront() {
  if (state.selection.size === 0) return;
  const leafIds = new Set(selectedObjects().map((obj) => obj.id));
  const selected = state.objects.filter((o) => leafIds.has(o.id));
  state.objects = state.objects.filter((o) => !leafIds.has(o.id)).concat(selected);
}

export function sendSelectedToBack() {
  if (state.selection.size === 0) return;
  const leafIds = new Set(selectedObjects().map((obj) => obj.id));
  const selected = state.objects.filter((o) => leafIds.has(o.id));
  state.objects = selected.concat(state.objects.filter((o) => !leafIds.has(o.id)));
}

/* -------------------------------------------------------------------------- */
/* Import / legacy migration                                                  */
/* -------------------------------------------------------------------------- */

const num = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const COLOR_PATTERN = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const safeColor = (value, fallback) =>
  typeof value === 'string' &&
  (COLOR_PATTERN.test(value) || value === 'transparent' || value === 'none')
    ? value
    : fallback;

/* Relative luminance (WCAG) so labels stay readable on any fill. */
function colorLuminance(value) {
  if (typeof value !== 'string' || !COLOR_PATTERN.test(value)) return 1;
  let hex = value.replace('#', '');
  if (hex.length === 3 || hex.length === 4) {
    hex = hex
      .split('')
      .map((char) => char + char)
      .join('');
  }
  if (hex.length !== 6 && hex.length !== 8) return 1;
  const channel = (offset) => {
    const c = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

function autoShapeTextColor(shape, dark) {
  const stops = shape.fillGradient?.stops;
  let fill = shape.fill;
  if (Array.isArray(stops) && stops.length) {
    fill = stops[Math.floor(stops.length / 2)]?.color || fill;
  }
  if (!fill || fill === 'transparent' || fill === 'none') {
    return dark ? '#f1f1f7' : '#1A1A1A';
  }
  return colorLuminance(fill) > 0.58 ? '#1A1A1A' : '#FFFFFF';
}

/**
 * Resolve the text colour for an object.
 *
 * Explicitly chosen colours always win. Untouched labels auto-adapt: shape
 * labels follow the contrast of their fill, free text follows the theme.
 */
export function resolveTextColor(obj, dark = false) {
  const base = obj?.textColor || obj?.color || '#1A1A1A';
  if (obj?.textColorCustom || obj?.colorCustom) return base;
  if (obj?.type === 'shape' || obj?.type === 'rect' || obj?.type === 'ellipse') {
    return autoShapeTextColor(obj, dark);
  }
  return dark && (base === '#1A1A1A' || base === '#050038') ? '#f1f1f7' : base;
}

function safeGradient(value) {
  if (!value || !Array.isArray(value.stops)) return null;
  const stops = value.stops
    .map((stop) => ({
      at: Math.min(1, Math.max(0, Number(stop?.at) || 0)),
      color: safeColor(stop?.color, '#FFFFFF'),
    }))
    .sort((a, b) => a.at - b.at)
    .slice(0, 8);
  if (stops.length < 2) return null;
  const angle = Number(value.angle);
  return { angle: Number.isFinite(angle) ? angle : 90, stops };
}

function normalizeObjectCore(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' && raw.id ? raw.id : newObjectId();
  const x = num(raw.x, 0);
  const y = num(raw.y, 0);
  const rich = typeof raw.rich === 'string' && raw.rich ? sanitizeRichHtml(raw.rich).slice(0, 60000) : '';
  const fontFamily = FONT_FAMILIES.includes(raw.fontFamily) ? raw.fontFamily : 'sans';
  const lineHeight = clamp(num(raw.lineHeight, 1.35), 0.9, 3);

  switch (raw.type) {
    case 'sticky':
      return {
        id,
        type: 'sticky',
        x,
        y,
        w: Math.max(60, num(raw.w, STICKY_SIZE)),
        h: Math.max(60, num(raw.h, STICKY_SIZE)),
        text: String(raw.text ?? '').slice(0, 20000),
        rich,
        fill: safeColor(raw.fill, STICKY_FILLS[0]),
        textColor: safeColor(raw.textColor, '#1A1A1A'),
        fontSize: clamp(num(raw.fontSize, 16), 4, 400),
        align: ['left', 'center', 'right'].includes(raw.align) ? raw.align : 'center',
        fontFamily,
        lineHeight,
        tags: Array.isArray(raw.tags)
          ? raw.tags.filter((tag) => typeof tag === 'string' && tag.trim()).slice(0, 10).map((tag) => tag.trim().slice(0, 24))
          : [],
      };
    case 'text':
      return {
        id,
        type: 'text',
        x,
        y,
        w: Math.max(40, num(raw.w, 260)),
        text: String(raw.text ?? '').slice(0, 20000),
        rich,
        color: safeColor(raw.color, '#1A1A1A'),
        colorCustom: Boolean(raw.colorCustom),
        fontSize: clamp(num(raw.fontSize, 20), 4, 400),
        bold: Boolean(raw.bold),
        italic: Boolean(raw.italic),
        align: ['left', 'center', 'right'].includes(raw.align) ? raw.align : 'left',
        fontFamily,
        lineHeight,
      };
    case 'rect':
    case 'ellipse':
      return {
        id,
        type: 'shape',
        kind: raw.type === 'ellipse' ? 'ellipse' : 'rect',
        x,
        y,
        w: Math.max(8, num(raw.w, SHAPE_SIZE.w)),
        h: Math.max(8, num(raw.h, SHAPE_SIZE.h)),
        fill: safeColor(raw.fill, 'transparent'),
        stroke: safeColor(raw.color, '#1A1A1A'),
        strokeWidth: clamp(num(raw.size, 2), 0, 100),
        text: String(raw.text ?? '').slice(0, 20000),
        rich,
        textColor: safeColor(raw.textColor, '#1A1A1A'),
        textColorCustom: Boolean(raw.textColorCustom),
        fontSize: clamp(num(raw.fontSize, 16), 4, 400),
        align: 'center',
        bold: false,
        italic: false,
        dash: false,
      };
    case 'shape':
      return {
        id,
        type: 'shape',
        kind: ['rect', 'round', 'ellipse', 'triangle', 'diamond', 'star', 'pentagon', 'hexagon', 'octagon', 'parallelogram', 'trapezoid', 'pill', 'speech', 'cylinder', 'cloud', 'cross', 'chevron', 'document', 'brace', 'banner', 'note', 'heart', 'shield', 'lightning', 'block-arrow-right', 'block-arrow-left', 'double-arrow'].includes(raw.kind) ? raw.kind : 'rect',
        x,
        y,
        w: Math.max(8, num(raw.w, SHAPE_SIZE.w)),
        h: Math.max(8, num(raw.h, SHAPE_SIZE.h)),
        fill: safeColor(raw.fill, '#FFFFFF'),
        fillGradient: safeGradient(raw.fillGradient),
        stroke: safeColor(raw.stroke, '#1A1A1A'),
        strokeWidth: clamp(num(raw.strokeWidth, 2), 0, 100),
        text: String(raw.text ?? '').slice(0, 20000),
        rich,
        textColor: safeColor(raw.textColor, '#1A1A1A'),
        textColorCustom: Boolean(raw.textColorCustom),
        fontSize: clamp(num(raw.fontSize, 16), 4, 400),
        align: ['left', 'center', 'right'].includes(raw.align) ? raw.align : 'center',
        bold: Boolean(raw.bold),
        italic: Boolean(raw.italic),
        dash: Boolean(raw.dash),
        fontFamily,
        lineHeight,
      };
    case 'arrow':
      return {
        id,
        type: 'line',
        x1: x,
        y1: y,
        x2: x + num(raw.w, 160),
        y2: y + num(raw.h, 0),
        color: safeColor(raw.color, '#1A1A1A'),
        width: clamp(num(raw.size, 2), 0.5, 80),
        arrowStart: false,
        arrowEnd: true,
        dash: false,
      };
    case 'line':
      return {
        id,
        type: 'line',
        x1: num(raw.x1, x),
        y1: num(raw.y1, y),
        x2: num(raw.x2, x + 160),
        y2: num(raw.y2, y),
        color: safeColor(raw.color, '#1A1A1A'),
        width: clamp(num(raw.width, 2), 0.5, 80),
        arrowStart: Boolean(raw.arrowStart),
        arrowEnd: raw.arrowEnd !== false,
        dash: Boolean(raw.dash),
      };
    case 'frame':
      return {
        id,
        type: 'frame',
        x,
        y,
        w: Math.max(40, num(raw.w, FRAME_SIZE.w)),
        h: Math.max(40, num(raw.h, FRAME_SIZE.h)),
        name: String(raw.name || 'Frame').slice(0, 80),
        fill: safeColor(raw.fill, 'transparent'),
        frameId: typeof raw.frameId === 'string' ? raw.frameId : undefined,
      };
    case 'image': {
      const w = Math.max(20, num(raw.w, 320));
      const h = Math.max(20, num(raw.h, 240));
      const crop = raw.crop && typeof raw.crop === 'object'
        ? {
            x: clamp(num(raw.crop.x, 0), 0, 1),
            y: clamp(num(raw.crop.y, 0), 0, 1),
            w: clamp(num(raw.crop.w, 1), 0.02, 1),
            h: clamp(num(raw.crop.h, 1), 0.02, 1),
          }
        : null;
      return {
        id,
        type: 'image',
        x,
        y,
        w,
        h,
        // Only embedded images are allowed: an imported board must never make
        // the "offline" app fetch a remote URL.
        src:
          typeof raw.src === 'string' && raw.src.startsWith('data:image/')
            ? raw.src
            : '',
        name: String(raw.name || 'Image'),
        naturalW: num(raw.naturalW, w),
        naturalH: num(raw.naturalH, h),
        crop: crop && crop.w > 0 && crop.h > 0 ? crop : null,
        fit: raw.fit === 'contain' ? 'contain' : 'cover',
        aspectLocked: Boolean(raw.aspectLocked),
      };
    }
    case 'stroke': {
      const points = Array.isArray(raw.points)
        ? raw.points
            .filter((p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)))
            .map((p) => {
              const point = { x: Number(p.x), y: Number(p.y) };
              if (p.p != null && Number.isFinite(Number(p.p))) point.p = clamp(Number(p.p), 0, 1);
              return point;
            })
        : [];
      if (points.length === 0) return null;
      return {
        id,
        type: 'stroke',
        points,
        color: safeColor(raw.color, '#1A1A1A'),
        width: clamp(num(raw.width, num(raw.size, 3)), 0.5, 80),
        opacity: clamp(num(raw.opacity, 1), 0, 1),
        mode: raw.mode === 'marker' ? 'marker' : 'pen',
        pressure: Boolean(raw.pressure) || points.some((point) => point.p != null),
      };
    }
    case 'mindmap': {
      const branches = (Array.isArray(raw.branches) ? raw.branches : [])
        .slice(0, 8)
        .map((branch) => ({
          text: String(typeof branch === 'string' ? branch : branch?.text || '').slice(0, 120),
          children: Array.isArray(branch?.children)
            ? branch.children
                .map((child) => String(typeof child === 'string' ? child : child?.text || '').slice(0, 80))
                .filter(Boolean)
                .slice(0, 6)
            : [],
        }))
        .filter((branch) => branch.text.trim());
      return {
        id,
        type: 'mindmap',
        x,
        y,
        w: Math.max(300, num(raw.w, 660)),
        h: Math.max(220, num(raw.h, 460)),
        title: String(raw.title || 'Central idea').slice(0, 120),
        branches: branches.length >= 2
          ? branches
          : [
              { text: 'Branch 1', children: [] },
              { text: 'Branch 2', children: [] },
            ],
        accent: safeColor(raw.accent, '#4262FF'),
        textColor: safeColor(raw.textColor, '#1A1A1A'),
        branchFill: safeColor(raw.branchFill, '#FFFFFF'),
      };
    }
    case 'card': {
      const checklist = (Array.isArray(raw.checklist) ? raw.checklist : [])
        .slice(0, 20)
        .map((item) => ({
          text: String(typeof item === 'string' ? item : item?.text || '').slice(0, 120),
          done: Boolean(typeof item === 'object' ? item?.done : false),
        }))
        .filter((item) => item.text.trim());
      return {
        id,
        type: 'card',
        x,
        y,
        w: Math.max(160, num(raw.w, 340)),
        h: Math.max(120, num(raw.h, 240)),
        title: String(raw.title || 'Card').slice(0, 120),
        body: String(raw.body || '').slice(0, 2000),
        checklist,
        fill: safeColor(raw.fill, '#FFFFFF'),
        accent: safeColor(raw.accent, '#4262FF'),
        textColor: safeColor(raw.textColor, '#1A1A1A'),
      };
    }
    case 'kanban': {
      const columns = (Array.isArray(raw.columns) ? raw.columns : [])
        .slice(0, 8)
        .map((column) => ({
          title: String(column?.title || 'Column').slice(0, 60),
          cards: (Array.isArray(column?.cards) ? column.cards : [])
            .slice(0, 30)
            .map((card) => ({
              text: String(typeof card === 'string' ? card : card?.text || '').slice(0, 200),
            }))
            .filter((card) => card.text.trim()),
        }));
      return {
        id,
        type: 'kanban',
        x,
        y,
        w: Math.max(300, num(raw.w, 860)),
        h: Math.max(220, num(raw.h, 520)),
        columns: columns.length
          ? columns
          : [{ title: 'To do', cards: [] }, { title: 'In progress', cards: [] }, { title: 'Done', cards: [] }],
        fill: safeColor(raw.fill, '#F4F5F9'),
        columnFill: safeColor(raw.columnFill, '#FFFFFF'),
        cardFill: safeColor(raw.cardFill, '#FFFFFF'),
        textColor: safeColor(raw.textColor, '#1A1A1A'),
        accent: safeColor(raw.accent, '#4262FF'),
      };
    }
    case 'poll': {
      const options = (Array.isArray(raw.options) ? raw.options : [])
        .slice(0, 12)
        .map((option) => ({
          text: String(option?.text ?? '').slice(0, 120),
          votes: Math.max(0, Math.round(num(option?.votes, 0))),
        }))
        .filter((option) => option.text);
      const fallback = options.length >= 2
        ? options
        : [
            { text: 'Option A', votes: 0 },
            { text: 'Option B', votes: 0 },
          ];
      return {
        id,
        type: 'poll',
        x,
        y,
        w: Math.max(220, num(raw.w, 420)),
        h: Math.max(160, num(raw.h, 300)),
        question: String(raw.question || 'Poll').slice(0, 240),
        options: fallback,
        myVote:
          Number.isInteger(raw.myVote) && raw.myVote >= 0 && raw.myVote < fallback.length
            ? raw.myVote
            : null,
        fill: safeColor(raw.fill, '#FFFFFF'),
        textColor: safeColor(raw.textColor, '#1A1A1A'),
        accent: safeColor(raw.accent, '#4262FF'),
      };
    }
    case 'file': {
      const data = typeof raw.data === 'string' && raw.data.startsWith('data:') ? raw.data : '';
      if (!data) return null;
      return {
        id,
        type: 'file',
        x,
        y,
        w: Math.max(140, num(raw.w, 280)),
        h: Math.max(70, num(raw.h, 108)),
        name: String(raw.name || 'Attachment').slice(0, 160),
        mime: String(raw.mime || 'application/octet-stream').slice(0, 120),
        size: Math.max(0, Math.round(num(raw.size, 0))),
        data,
      };
    }
    case 'table': {
      const rowCount = Math.max(1, Math.min(40, Math.round(num(raw.rows, 3))));
      const colCount = Math.max(1, Math.min(12, Math.round(num(raw.cols, 3))));
      const sourceCells = Array.isArray(raw.cells) ? raw.cells : [];
      const cells = Array.from({ length: rowCount }, (_, r) =>
        Array.from({ length: colCount }, (_, c) => {
          const value = sourceCells[r]?.[c];
          return typeof value === 'string' ? value.slice(0, 400) : '';
        }),
      );
      const colWidths = Array.from({ length: colCount }, (_, c) =>
        clamp(num(raw.colWidths?.[c], 1), 0.4, 4),
      );
      const merges = (Array.isArray(raw.merges) ? raw.merges : [])
        .filter((merge) => merge && Number.isInteger(merge.r) && Number.isInteger(merge.c))
        .map((merge) => ({
          r: clamp(merge.r, 0, rowCount - 1),
          c: clamp(merge.c, 0, colCount - 1),
          rowSpan: clamp(Math.round(num(merge.rowSpan, 1)), 1, rowCount),
          colSpan: clamp(Math.round(num(merge.colSpan, 1)), 1, colCount),
        }))
        .filter((merge) => merge.r + merge.rowSpan <= rowCount && merge.c + merge.colSpan <= colCount);
      return {
        id,
        type: 'table',
        x,
        y,
        w: Math.max(120, num(raw.w, 480)),
        h: Math.max(80, num(raw.h, 240)),
        rows: rowCount,
        cols: colCount,
        cells,
        header: raw.header !== false,
        headerBold: raw.headerBold !== false,
        striped: Boolean(raw.striped),
        align: ['left', 'center', 'right'].includes(raw.align) ? raw.align : 'left',
        colWidths,
        merges,
        fill: safeColor(raw.fill, '#FFFFFF'),
        headerFill: safeColor(raw.headerFill, '#EEF4FF'),
        stroke: safeColor(raw.stroke, '#D9D9E0'),
        textColor: safeColor(raw.textColor, '#1A1A1A'),
        fontSize: clamp(num(raw.fontSize, 14), 6, 72),
      };
    }
    case 'comment':
      return {
        id,
        type: 'comment',
        x,
        y,
        w: 34,
        h: 34,
        text: String(raw.text || '').slice(0, 4000),
        author: String(raw.author || 'You').slice(0, 60),
        replies: Array.isArray(raw.replies)
          ? raw.replies
              .filter((reply) => reply && typeof reply.text === 'string')
              .slice(0, 100)
              .map((reply) => ({
                text: reply.text.slice(0, 4000),
                author: String(reply.author || 'You').slice(0, 60),
                createdAt: num(reply.createdAt, Date.now()),
              }))
          : [],
        resolved: Boolean(raw.resolved),
        createdAt: num(raw.createdAt, Date.now()),
      };
    case 'sticker':
      return {
        id,
        type: 'sticker',
        x,
        y,
        w: Math.max(24, num(raw.w, 88)),
        h: Math.max(24, num(raw.h, 88)),
        emoji: String(raw.emoji || '⭐').slice(0, 8),
      };
    case 'embed': {
      const url = typeof raw.url === 'string' ? raw.url : '';
      if (!/^https?:\/\//i.test(url)) return null;
      return {
        id,
        type: 'embed',
        x,
        y,
        w: Math.max(120, num(raw.w, 420)),
        h: Math.max(80, num(raw.h, 240)),
        url,
        title: String(raw.title || 'Embed').slice(0, 120),
        preview:
          typeof raw.preview === 'string' && raw.preview.startsWith('data:image/')
            ? raw.preview
            : '',
      };
    }
    default:
      return null;
  }
}

/** Adds the properties shared by every object type. */
function normalizeObject(raw) {
  const obj = normalizeObjectCore(raw);
  if (!obj) return null;
  obj.rotation = supportsRotation(obj) ? normalizeDegrees(num(raw.rotation, 0)) : 0;
  obj.locked = Boolean(raw.locked);
  obj.hidden = Boolean(raw.hidden);
  return obj;
}

/** Validates the group tree and rebuilds direct membership from childIds. */
function normalizeGroups(rawGroups, objects) {
  const objectIds = new Set(objects.map((obj) => obj.id));
  const source = Array.isArray(rawGroups) ? rawGroups : [];
  const candidates = [];
  const byId = new Map();
  const seen = new Set();
  for (const raw of source) {
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string') continue;
    if (seen.has(raw.id) || objectIds.has(raw.id)) continue;
    seen.add(raw.id);
    const group = {
      id: raw.id,
      childIds: [],
      parentId: null,
      name: String(raw.name || 'Group').slice(0, 80),
      locked: Boolean(raw.locked),
      hidden: Boolean(raw.hidden),
    };
    candidates.push(group);
    byId.set(group.id, group);
  }

  const owner = new Map();
  for (const raw of source) {
    const group = raw && byId.get(raw.id);
    if (!group || !Array.isArray(raw.childIds)) continue;
    for (const childId of raw.childIds) {
      if (typeof childId !== 'string') continue;
      if (childId === group.id || owner.has(childId)) continue;
      if (!objectIds.has(childId) && !byId.has(childId)) continue;
      group.childIds.push(childId);
      owner.set(childId, group.id);
    }
  }

  // Drop empty groups repeatedly; a removed child group disappears from its parent.
  let changed = true;
  while (changed) {
    changed = false;
    for (const group of [...byId.values()]) {
      group.childIds = group.childIds.filter(
        (childId) => objectIds.has(childId) || byId.has(childId),
      );
      if (group.childIds.length > 0) continue;
      const parent = byId.get(owner.get(group.id));
      if (parent) parent.childIds = parent.childIds.filter((id) => id !== group.id);
      byId.delete(group.id);
      owner.delete(group.id);
      changed = true;
    }
  }

  // Break cycles: if walking parents returns to the group, detach it.
  for (const group of byId.values()) {
    let current = group.id;
    const walked = new Set();
    for (;;) {
      const parentId = owner.get(current);
      if (!parentId) break;
      if (walked.has(parentId) || parentId === group.id) {
        const parent = byId.get(parentId);
        if (parent) parent.childIds = parent.childIds.filter((id) => id !== group.id);
        owner.delete(group.id);
        break;
      }
      walked.add(parentId);
      current = parentId;
    }
  }

  owner.clear();
  for (const group of byId.values()) {
    group.childIds = group.childIds.filter(
      (childId) => objectIds.has(childId) || byId.has(childId),
    );
    for (const childId of group.childIds) {
      if (!owner.has(childId)) owner.set(childId, group.id);
    }
  }

  for (const obj of objects) delete obj.groupId;
  for (const obj of objects) {
    const groupId = owner.get(obj.id);
    if (groupId && byId.has(groupId)) obj.groupId = groupId;
  }
  for (const group of byId.values()) {
    const parentId = owner.get(group.id);
    group.parentId = parentId && byId.has(parentId) ? parentId : null;
    group.childIds = group.childIds.filter((id) => objectIds.has(id) || byId.has(id));
  }

  // Group-level lock/hide applies to every descendant.
  for (const group of byId.values()) {
    if (!group.locked && !group.hidden) continue;
    const stack = [...group.childIds];
    const visited = new Set();
    while (stack.length) {
      const id = stack.pop();
      if (visited.has(id)) continue;
      visited.add(id);
      const childGroup = byId.get(id);
      if (childGroup) {
        stack.push(...childGroup.childIds);
        continue;
      }
      const obj = objects.find((o) => o.id === id);
      if (obj) {
        if (group.locked) obj.locked = true;
        if (group.hidden) obj.hidden = true;
      }
    }
  }

  return [...byId.values()];
}

export function normalizeBoardData(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const objects = [];
  const seen = new Set();
  const rawFrameIds = new Map();
  for (const item of Array.isArray(source.objects) ? source.objects : []) {
    if (item && typeof item.id === 'string' && typeof item.frameId === 'string') {
      rawFrameIds.set(item.id, item.frameId);
    }
  }
  for (const item of Array.isArray(source.objects) ? source.objects : []) {
    const obj = normalizeObject(item);
    if (!obj || seen.has(obj.id)) continue;
    seen.add(obj.id);
    objects.push(obj);
  }
  const ids = new Set(objects.map((o) => o.id));
  const connectors = [];
  for (const item of Array.isArray(source.connectors) ? source.connectors : []) {
    if (!item || typeof item !== 'object') continue;
    const from = String(item.from || '');
    const to = String(item.to || '');
    if (!ids.has(from) || !ids.has(to) || from === to) continue;
    connectors.push({
      id: typeof item.id === 'string' && item.id ? item.id : newConnectorId(),
      from,
      to,
      fromSide: item.fromSide || 'auto',
      toSide: item.toSide || 'auto',
      color: safeColor(item.color, '#6B6B7B'),
      width: clamp(num(item.width, num(item.size, 2)), 0.5, 80),
      dashed: Boolean(item.dashed),
      arrowStart: Boolean(item.arrowStart),
      arrowEnd: item.arrowEnd !== false,
      routing: ['curved', 'straight', 'orthogonal'].includes(item.routing) ? item.routing : 'curved',
      label: String(item.label || '').slice(0, 240),
      labelOffset:
        item.labelOffset &&
        Number.isFinite(Number(item.labelOffset.x)) &&
        Number.isFinite(Number(item.labelOffset.y))
          ? { x: Number(item.labelOffset.x), y: Number(item.labelOffset.y) }
          : null,
      waypoints: Array.isArray(item.waypoints)
        ? item.waypoints
            .filter((p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)))
            .slice(0, 40)
            .map((p) => ({ x: Number(p.x), y: Number(p.y) }))
        : [],
    });
  }

  // Frame membership: keep explicit memberships that still point at a real
  // frame, otherwise infer from geometry. This makes overlapping duplicate
  // frames behave predictably.
  const frames = objects.filter((obj) => obj.type === 'frame');
  const frameIds = new Set(frames.map((frame) => frame.id));
  const frameById = new Map(frames.map((frame) => [frame.id, frame]));
  const frameHasAncestor = (frame, ancestorId) => {
    let current = frame;
    const seen = new Set();
    while (current?.frameId) {
      if (seen.has(current.frameId)) return false;
      seen.add(current.frameId);
      if (current.frameId === ancestorId) return true;
      current = frameById.get(current.frameId);
    }
    return false;
  };
  const insideFrame = (frame, obj) => {
    const center = obj.type === 'frame'
      ? { x: obj.x + obj.w / 2, y: obj.y + obj.h / 2 }
      : objectCenter(obj);
    return (
      center.x >= frame.x &&
      center.x <= frame.x + frame.w &&
      center.y >= frame.y &&
      center.y <= frame.y + frame.h
    );
  };
  for (const frame of frames) {
    const parent = frame.frameId ? frameById.get(frame.frameId) : null;
    if (
      !parent ||
      parent.id === frame.id ||
      !insideFrame(parent, frame) ||
      frameHasAncestor(parent, frame.id)
    ) {
      delete frame.frameId;
    }
  }
  for (const frame of frames) {
    if (frame.frameId) continue;
    for (let i = frames.length - 1; i >= 0; i -= 1) {
      const candidate = frames[i];
      if (candidate.id === frame.id) continue;
      if (frameHasAncestor(candidate, frame.id)) continue;
      if (insideFrame(candidate, frame)) {
        frame.frameId = candidate.id;
        break;
      }
    }
  }
  for (const obj of objects) {
    if (obj.type === 'frame') continue;
    const savedFrameId = rawFrameIds.get(obj.id);
    if (savedFrameId && frameIds.has(savedFrameId)) {
      obj.frameId = savedFrameId;
      continue;
    }
    const center = objectCenter(obj);
    const frame = [...frames].reverse().find(
      (candidate) =>
        center.x >= candidate.x &&
        center.x <= candidate.x + candidate.w &&
        center.y >= candidate.y &&
        center.y <= candidate.y + candidate.h,
    );
    if (frame) obj.frameId = frame.id;
    else delete obj.frameId;
  }

  const groups = normalizeGroups(source.groups, objects);

  return {
    name: source.name ? String(source.name).slice(0, 80) : 'Untitled board',
    starred: Boolean(source.starred),
    objects,
    connectors,
    groups,
  };
}

export function applyBoardData(data) {
  state.objects = data.objects;
  state.connectors = data.connectors;
  state.groups = data.groups || [];
  state.board.name = data.name || 'Untitled board';
  state.board.starred = Boolean(data.starred);
  state.selection.clear();
  state.hover = null;
  state.editingId = null;
  state.groupScope = null;
  state.clipboard = null;
  syncIdCounters();
}

