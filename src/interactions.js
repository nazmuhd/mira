/* Pointer interaction state machine. One window-level move/up listener keeps
   dragging smooth and avoids the classic "lost mouseup" bug. */

import {
  state,
  getObject,
  selectedObjects,
  setSelection,
  clearSelection,
  toggleSelection,
  newObjectId,
  selectionTargetForLeaf,
  topLevelId,
  expandedLeafIds,
  isDescendantOf,
  selectedConnectors,
} from './state.js';
import {
  addObject,
  addConnector,
  createConnector,
  createFrame,
  createLine,
  createShape,
  createSticky,
  createStroke,
  createText,
  objectBounds,
  getSelectionHandles,
  getRotationHandle,
  querySpatial,
  invalidateSpatial,
  connectorHandles,
  connectorLabelBox,
  connectorLabelPoint,
  connectorRoute,
  selectionBounds,
  localBounds,
  objectCenter,
  supportsRotation,
  hitTest,
  frameChildren,
  normalizeRect,
  unionBounds,
  minSizeFor,
  removeIds,
  boundsIntersect,
  attachPointsFor,
  distanceToSegment,
  assignFrameMembership,
  assignObjectsToFrame,
  FRAME_SIZE,
  SHAPE_SIZE,
  pollOptionAt,
} from './board.js';
import {
  screenToWorld,
  worldToScreen,
  zoomAt,
  stopCameraAnimation,
  visibleWorldRect,
} from './camera.js';
import { commit } from './history.js';
import { startEditing, commitEditing, isEditing } from './editing.js';
import { emit, on, clamp, hasModal, isEditableTarget, deepClone } from './lib.js';
import { rotateVector, rotatePoint, normalizeDegrees, angleDegrees, snapDegrees, pointInPolygon } from './geometry.js';
import { invalidate, markContentDirty } from './render.js';
import { setTool } from './toolbar.js';
import { openImagePicker } from './io.js';
import { showContextMenu } from './ui/context-menu.js';
import { toast } from './ui/toast.js';
import { enterGroupScope, exitGroupScope } from './groups.js';
import { createCommentAt, openCommentThread, openEmbed } from './extras.js';
import { richLinkAtPoint } from './rich-text.js';
import {
  openInlineTableEditor,
  openInlinePollEditor,
  openInlineKanbanEditor,
  openInlineCardEditor,
  openInlineMindmapEditor,
  votePoll,
} from './widgets.js';
import { openFileAttachment } from './files.js';

const HANDLE_CURSORS = {
  nw: 'nwse-resize',
  n: 'ns-resize',
  ne: 'nesw-resize',
  e: 'ew-resize',
  se: 'nwse-resize',
  s: 'ns-resize',
  sw: 'nesw-resize',
  w: 'ew-resize',
  p1: 'crosshair',
  p2: 'crosshair',
  rotate: 'grab',
};

let canvas = null;
let drag = null;
let hoverRaf = 0;
let hoverEvent = null;
let spaceHeld = false;
const touchPointers = new Map();
let pinch = null;
let longPressTimer = 0;
let longPressStart = null;
let brushCursor = null;
let brushCursorPos = { x: 0, y: 0 };
let eraseRaf = 0;

function clearLongPress() {
  clearTimeout(longPressTimer);
  longPressTimer = 0;
  longPressStart = null;
}

function beginPinch() {
  if (touchPointers.size < 2) return;
  cancelInteraction();
  clearLongPress();
  stopCameraAnimation();
  const [a, b] = [...touchPointers.values()];
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
  pinch = {
    startDist: dist,
    startMid: mid,
    startCamera: { ...state.camera },
    worldMid: screenToWorld(mid.x, mid.y),
  };
  state.hover = null;
  state.hoverHandle = null;
  invalidate();
}

function updatePinch() {
  if (!pinch || touchPointers.size < 2) return;
  const [a, b] = [...touchPointers.values()];
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
  const zoom = Math.min(4, Math.max(0.05, pinch.startCamera.zoom * (dist / pinch.startDist)));
  state.camera.zoom = zoom;
  state.camera.x = mid.x - pinch.worldMid.x * zoom;
  state.camera.y = mid.y - pinch.worldMid.y * zoom;
  emit('view');
}

export function initInteractions() {
  canvas = document.getElementById('board');

  canvas.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('dblclick', onDoubleClick);
  canvas.addEventListener('contextmenu', onContextMenu);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('pointerenter', () => {
    state.pointerInside = true;
    syncBrushCursor();
    updateCursor();
  });
  canvas.addEventListener('pointerleave', () => {
    state.pointerInside = false;
    hideBrushCursor();
    if (!drag) {
      state.hover = null;
      state.hoverHandle = null;
      invalidate();
    }
    updateCursor();
  });
  canvas.addEventListener('auxclick', (event) => event.preventDefault());
  canvas.addEventListener('mousedown', (event) => {
    if (event.button === 1) event.preventDefault();
  });

  window.addEventListener('keydown', onSpaceDown);
  window.addEventListener('keyup', onSpaceUp);
  window.addEventListener('blur', () => {
    if (drag) finishDrag();
    spaceHeld = false;
    state.spaceDown = false;
    touchPointers.clear();
    pinch = null;
    clearLongPress();
    updateCursor();
  });

  on('tool', () => {
    if (drag) cancelInteraction();
    state.hoverHandle = null;
    updateCursor();
    syncBrushCursor();
    invalidate();
  });
  on('view', syncBrushCursor);
  on('editing', () => {
    updateCursor();
    invalidate();
  });

  updateCursor();
  ensureBrushCursor();
}

/* -------------------------------------------------------------------------- */
/* Pointer down                                                               */
/* -------------------------------------------------------------------------- */

function onPointerDown(event) {
  if (event.button === 2) return;
  if (hasModal()) return;
  stopCameraAnimation();
  if (isEditing()) commitEditing();
  if (drag) finishDrag();

  state.pointerInside = true;
  updateBrushCursor(event.clientX, event.clientY);
  const wp = screenToWorld(event.clientX, event.clientY);
  state.pointer = wp;

  if (event.pointerType === 'touch') {
    touchPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (touchPointers.size >= 2) {
      beginPinch();
      return;
    }
    longPressStart = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
    clearTimeout(longPressTimer);
    longPressTimer = setTimeout(() => {
      if (!longPressStart || touchPointers.size > 1 || state.tool !== 'select') return;
      const point = { ...longPressStart };
      longPressStart = null;
      cancelInteraction();
      const world = screenToWorld(point.x, point.y);
      const hit = hitTest(world.x, world.y);
      if (hit?.kind === 'object') {
        const targetId = selectionTargetForLeaf(hit.object.id);
        if (!state.selection.has(targetId)) setSelection([targetId]);
      } else if (hit?.kind === 'connector') {
        setSelection([hit.id]);
      }
      if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(10);
      showContextMenu(point.x, point.y, hit);
    }, 560);
  }

  if (event.button === 1 || spaceHeld || state.tool === 'pan') {
    beginPan(event);
    return;
  }

  if (state.tool === 'select') {
    beginSelect(event, wp);
    return;
  }

  if (state.tool === 'lasso') {
    beginLasso(event, wp);
    return;
  }

  if (state.tool === 'sticky') {
    const sticky = createSticky(wp.x, wp.y);
    addObject(sticky);
    setSelection([sticky.id]);
    setTool('select');
    commit();
    startEditing(sticky.id);
    return;
  }

  if (state.tool === 'text') {
    const text = createText(wp.x - 4, wp.y - 10);
    addObject(text);
    setSelection([text.id]);
    setTool('select');
    startEditing(text.id);
    return;
  }

  if (state.tool === 'shape') {
    beginShapeDraw(event, wp);
    return;
  }

  if (state.tool === 'frame') {
    beginFrameDraw(event, wp);
    return;
  }

  if (state.tool === 'pen') {
    beginStroke(wp, event);
    return;
  }

  if (state.tool === 'eraser') {
    drag = {
      mode: 'erase',
      changed: false,
      last: wp,
      radius: 14 / state.camera.zoom,
      removed: new Set(),
      added: [],
      pending: [],
    };
    eraseAt(wp, drag);
    flushErase(drag);
    return;
  }

  if (state.tool === 'connect') {
    beginConnect(event, wp);
    return;
  }

  if (state.tool === 'comment') {
    setTool('select');
    createCommentAt(wp.x, wp.y);
    return;
  }

  if (state.tool === 'image') {
    openImagePicker(wp);
    setTool('select');
  }
}

function beginSelect(event, wp) {
  const labelHit = hitConnectorLabel(event.clientX, event.clientY);
  if (labelHit) {
    const { conn, box, wp: point } = labelHit;
    drag = {
      mode: 'connector-label',
      conn,
      orig: conn.labelOffset ? { ...conn.labelOffset } : null,
      grabX: point.x - (box.x + box.w / 2),
      grabY: point.y - (box.y + box.h / 2),
      moved: false,
    };
    setSelection([conn.id]);
    updateCursor();
    return;
  }
  const connHandle = hitConnectorHandle(event.clientX, event.clientY);
  if (connHandle) {
    beginWaypointDrag(connHandle);
    return;
  }
  const handle = hitHandle(event.clientX, event.clientY);
  if (handle) {
    beginResize(event, wp, handle);
    return;
  }

  const hit = hitTest(wp.x, wp.y);

  if (!hit) {
    if (!event.shiftKey) {
      clearSelection();
      state.groupScope = null;
    }
    beginMarquee(event, wp);
    return;
  }

  if (hit.kind === 'connector') {
    if (event.shiftKey) toggleSelection(hit.id);
    else setSelection([hit.id]);
    drag = { mode: 'noop' };
    updateCursor();
    return;
  }

  const obj = hit.object;
  if (obj.type === 'poll' && state.selection.has(obj.id) && !event.shiftKey) {
    const option = pollOptionAt(obj, wp.x, wp.y);
    if (option >= 0) {
      votePoll(obj, option);
      return;
    }
  }
  if (state.groupScope && !isDescendantOf(obj.id, state.groupScope)) {
    state.groupScope = null;
  }
  const targetId = selectionTargetForLeaf(obj.id);
  if (event.shiftKey) {
    toggleSelection(targetId);
    if (!state.selection.has(targetId)) {
      drag = { mode: 'noop' };
      return;
    }
  } else if (!state.selection.has(targetId)) {
    setSelection([targetId]);
  }

  beginMove(event, wp);
}

/* -------------------------------------------------------------------------- */
/* Pan                                                                        */
/* -------------------------------------------------------------------------- */

function beginPan(event) {
  stopCameraAnimation();
  drag = {
    mode: 'pan',
    sx: event.clientX,
    sy: event.clientY,
    x: state.camera.x,
    y: state.camera.y,
  };
  updateCursor();
}

/* -------------------------------------------------------------------------- */
/* Selection → move                                                           */
/* -------------------------------------------------------------------------- */

function collectMoveItems() {
  const ids = new Set();
  for (const obj of selectedObjects()) {
    if (!obj.locked) ids.add(obj.id);
    if (obj.type === 'frame' && !obj.locked) {
      for (const child of frameChildren(obj)) {
        if (!child.locked) ids.add(child.id);
      }
    }
  }
  return [...ids].map((id) => snapshotOf(getObject(id))).filter(Boolean);
}

function snapshotOf(obj) {
  if (!obj) return null;
  return {
    ref: obj,
    type: obj.type,
    x: obj.x,
    y: obj.y,
    w: obj.w,
    h: obj.h,
    x1: obj.x1,
    y1: obj.y1,
    x2: obj.x2,
    y2: obj.y2,
    points: obj.points ? obj.points.map((p) => ({ x: p.x, y: p.y })) : null,
    fontSize: obj.fontSize,
    width: obj.width,
    rotation: obj.rotation || 0,
  };
}

function restoreSnapshot(item) {
  const obj = item.ref;
  if (!obj) return;
  if (item.type === 'stroke' && item.points) {
    obj.points = item.points.map((p) => ({ x: p.x, y: p.y }));
  } else if (item.type === 'line') {
    obj.x1 = item.x1;
    obj.y1 = item.y1;
    obj.x2 = item.x2;
    obj.y2 = item.y2;
  } else if (item.type === 'text') {
    obj.x = item.x;
    obj.y = item.y;
    obj.w = item.w;
  } else {
    obj.x = item.x;
    obj.y = item.y;
    obj.w = item.w;
    obj.h = item.h;
  }
  if (item.fontSize != null) obj.fontSize = item.fontSize;
  if (item.width != null) obj.width = item.width;
  if (item.rotation != null) obj.rotation = item.rotation;
}

function beginMove(event, wp) {
  const items = collectMoveItems();
  if (items.length === 0) {
    drag = { mode: 'noop' };
    if (state.selection.size > 0) {
      const locked = [...state.selection].some((id) => getObject(id)?.locked);
      if (locked) toast('This object is locked');
    }
    return;
  }
  const bbox = unionBounds(items.map((item) => objectBounds(item.ref)));
  drag = {
    mode: 'move',
    sx: event.clientX,
    sy: event.clientY,
    start: wp,
    items,
    bbox,
    ids: new Set(items.map((item) => item.ref.id)),
    moved: false,
  };
  state.guides = [];
  updateCursor();
}

function updateMove(event) {
  const wp = screenToWorld(event.clientX, event.clientY);
  let dx = wp.x - drag.start.x;
  let dy = wp.y - drag.start.y;

  if (event.shiftKey) {
    if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
    else dx = 0;
  }

  let guides = [];
  if (state.settings.snap && !event.altKey && drag.bbox) {
    const snapped = computeSnap(drag.bbox, dx, dy, drag.ids);
    dx = snapped.dx;
    dy = snapped.dy;
    guides = snapped.guides;
  }
  state.guides = guides;

  for (const item of drag.items) {
    const obj = item.ref;
    if (item.type === 'stroke') {
      for (let i = 0; i < obj.points.length; i += 1) {
        obj.points[i].x = item.points[i].x + dx;
        obj.points[i].y = item.points[i].y + dy;
      }
    } else if (item.type === 'line') {
      obj.x1 = item.x1 + dx;
      obj.y1 = item.y1 + dy;
      obj.x2 = item.x2 + dx;
      obj.y2 = item.y2 + dy;
    } else {
      obj.x = item.x + dx;
      obj.y = item.y + dy;
    }
  }

  if (Math.abs(dx) > 0.03 || Math.abs(dy) > 0.03) drag.moved = true;
  markContentDirty();
  invalidate();
}

function computeSnap(bbox, dx, dy, movingIds) {
  const zoom = state.camera.zoom || 1;
  const threshold = 7 / zoom;
  const view = visibleWorldRect(160 / zoom);
  const xLines = [bbox.x + dx, bbox.x + bbox.w / 2 + dx, bbox.x + bbox.w + dx];
  const yLines = [bbox.y + dy, bbox.y + bbox.h / 2 + dy, bbox.y + bbox.h + dy];
  let bestX = null;
  let bestY = null;

  for (const { obj, bounds: b } of querySpatial(view.x, view.y, view.w, view.h)) {
    if (movingIds.has(obj.id)) continue;
    if (!boundsIntersect(b, view)) continue;
    const targetsX = [b.x, b.x + b.w / 2, b.x + b.w];
    const targetsY = [b.y, b.y + b.h / 2, b.y + b.h];

    for (const line of xLines) {
      for (const target of targetsX) {
        const diff = target - line;
        if (Math.abs(diff) <= threshold && (!bestX || Math.abs(diff) < Math.abs(bestX.diff))) {
          bestX = { diff, pos: target };
        }
      }
    }
    for (const line of yLines) {
      for (const target of targetsY) {
        const diff = target - line;
        if (Math.abs(diff) <= threshold && (!bestY || Math.abs(diff) < Math.abs(bestY.diff))) {
          bestY = { diff, pos: target };
        }
      }
    }
  }

  const guides = [];
  if (bestX) {
    dx += bestX.diff;
    guides.push({ axis: 'x', pos: bestX.pos });
  }
  if (bestY) {
    dy += bestY.diff;
    guides.push({ axis: 'y', pos: bestY.pos });
  }
  if (!bestX) {
    const spacing = computeSpacingSnap(bbox, dx, dy, movingIds, 'x', threshold, view);
    if (spacing) {
      dx += spacing.delta;
      guides.push(spacing.guide);
    }
  }
  if (!bestY) {
    const spacing = computeSpacingSnap(bbox, dx, dy, movingIds, 'y', threshold, view);
    if (spacing) {
      dy += spacing.delta;
      guides.push(spacing.guide);
    }
  }
  return { dx, dy, guides };
}

/** Detects equal gaps between neighbours while dragging. */
function computeSpacingSnap(bbox, dx, dy, movingIds, axis, threshold, view) {
  const horizontal = axis === 'x';
  const others = [];
  for (const obj of state.objects) {
    if (movingIds.has(obj.id) || obj.hidden) continue;
    const b = objectBounds(obj);
    if (!boundsIntersect(b, view)) continue;
    if (horizontal) {
      const overlap =
        Math.min(bbox.y + bbox.h + dy, b.y + b.h) - Math.max(bbox.y + dy, b.y);
      if (overlap < Math.min(24, b.h * 0.5)) continue;
      others.push({ s: b.x, e: b.x + b.w });
    } else {
      const overlap =
        Math.min(bbox.x + bbox.w + dx, b.x + b.w) - Math.max(bbox.x + dx, b.x);
      if (overlap < Math.min(24, b.w * 0.5)) continue;
      others.push({ s: b.y, e: b.y + b.h });
    }
  }
  if (others.length < 2) return null;
  others.sort((a, b) => a.s - b.s);

  const gaps = [];
  for (let i = 1; i < others.length; i += 1) {
    const gap = others[i].s - others[i - 1].e;
    if (gap > 0.5) gaps.push(gap);
  }
  if (!gaps.length) return null;

  const start = (horizontal ? bbox.x : bbox.y) + (horizontal ? dx : dy);
  const end = start + (horizontal ? bbox.w : bbox.h);
  let best = null;
  const consider = (delta, from, to) => {
    if (Math.abs(delta) > threshold) return;
    if (!best || Math.abs(delta) < Math.abs(best.delta)) best = { delta, from, to };
  };

  let leftNeighbor = null;
  let rightNeighbor = null;
  for (const item of others) {
    if (item.e <= start && (!leftNeighbor || item.e > leftNeighbor.e)) leftNeighbor = item;
    if (item.s >= end && (!rightNeighbor || item.s < rightNeighbor.s)) rightNeighbor = item;
  }

  if (leftNeighbor) {
    const current = start - leftNeighbor.e;
    for (const gap of gaps) consider(gap - current, leftNeighbor.e, leftNeighbor.e + gap);
  }
  if (rightNeighbor) {
    const current = rightNeighbor.s - end;
    for (const gap of gaps) consider(current - gap, rightNeighbor.s - gap, rightNeighbor.s);
  }
  if (leftNeighbor && rightNeighbor) {
    const gapA = start - leftNeighbor.e;
    const gapB = rightNeighbor.s - end;
    consider((gapB - gapA) / 2, leftNeighbor.e, rightNeighbor.s);
  }
  if (!best) return null;
  return {
    delta: best.delta,
    guide: horizontal
      ? { axis: 'x', type: 'spacing', pos: bbox.y + bbox.h / 2 + dy, from: best.from, to: best.to }
      : { axis: 'y', type: 'spacing', pos: bbox.x + bbox.w / 2 + dx, from: best.from, to: best.to },
  };
}

/* -------------------------------------------------------------------------- */
/* Resize                                                                     */
/* -------------------------------------------------------------------------- */

function hitHandle(sx, sy) {
  if (state.tool !== 'select') return null;
  const handles = getSelectionHandles();
  for (const handle of handles) {
    const p = worldToScreen(handle.x, handle.y);
    if (Math.hypot(sx - p.x, sy - p.y) <= 9) return handle;
  }
  const rotate = getRotationHandle(state.camera.zoom);
  if (rotate) {
    const p = worldToScreen(rotate.x, rotate.y);
    if (Math.hypot(sx - p.x, sy - p.y) <= 10 && !state.editingId) {
      return { name: 'rotate', x: rotate.x, y: rotate.y };
    }
  }
  return null;
}

function hitConnectorHandle(sx, sy) {
  if (state.tool !== 'select') return null;
  const conns = selectedConnectors();
  if (conns.length !== 1) return null;
  const conn = conns[0];
  const { waypoints, adds } = connectorHandles(conn);
  for (const point of waypoints) {
    const p = worldToScreen(point.x, point.y);
    if (Math.hypot(sx - p.x, sy - p.y) <= 8) {
      return { kind: 'waypoint', conn, index: point.index, name: `waypoint-${point.index}` };
    }
  }
  for (const point of adds) {
    const p = worldToScreen(point.x, point.y);
    if (Math.hypot(sx - p.x, sy - p.y) <= 7.5) {
      return {
        kind: 'waypoint-add',
        conn,
        index: point.index,
        x: point.x,
        y: point.y,
        name: `waypoint-add-${point.index}`,
      };
    }
  }
  return null;
}

function hitConnectorLabel(sx, sy) {
  if (state.tool !== 'select') return null;
  if (state.camera.zoom < 0.3) return null;
  const conns = selectedConnectors();
  if (conns.length !== 1 || !conns[0].label) return null;
  const box = connectorLabelBox(conns[0]);
  if (!box) return null;
  const wp = screenToWorld(sx, sy);
  if (
    wp.x >= box.x &&
    wp.x <= box.x + box.w &&
    wp.y >= box.y &&
    wp.y <= box.y + box.h
  ) {
    return { conn: conns[0], box, wp };
  }
  return null;
}

function beginWaypointDrag(handle) {
  const conn = handle.conn;
  if (!Array.isArray(conn.waypoints)) conn.waypoints = [];
  if (handle.kind === 'waypoint-add') {
    conn.waypoints.splice(handle.index, 0, { x: handle.x, y: handle.y });
  }
  const point = conn.waypoints[handle.index] || { x: handle.x, y: handle.y };
  setSelection([conn.id]);
  drag = {
    mode: 'waypoint',
    conn,
    index: handle.index,
    orig: { x: point.x, y: point.y },
    added: handle.kind === 'waypoint-add',
    moved: false,
  };
  updateCursor();
  invalidate();
}

function beginResize(event, wp, handle) {
  if (handle.name === 'rotate') {
    beginRotate(wp);
    return;
  }
  const objs = selectedObjects().filter((obj) => !obj.locked);
  if (objs.length === 0) return;

  if (objs.length === 1 && objs[0].type === 'line' && (handle.name === 'p1' || handle.name === 'p2')) {
    drag = {
      mode: 'line-end',
      obj: objs[0],
      handle: handle.name,
      orig: { x1: objs[0].x1, y1: objs[0].y1, x2: objs[0].x2, y2: objs[0].y2 },
    };
    return;
  }

  const bbox = unionBounds(objs.map((obj) => objectBounds(obj)));
  if (!bbox) return;
  const single = objs.length === 1 ? objs[0] : null;
  drag = {
    mode: 'resize',
    handle: handle.name,
    start: wp,
    bbox,
    origRect: single ? localBounds(single) : null,
    rotation: single && supportsRotation(single) ? single.rotation || 0 : 0,
    items: objs.map((obj) => snapshotOf(obj)),
    single,
    moved: false,
  };
  state.guides = [];
}

function beginRotate(wp) {
  const objs = selectedObjects().filter((obj) => supportsRotation(obj) && !obj.locked);
  if (objs.length === 0) return;
  let center;
  if (objs.length === 1) {
    center = objectCenter(objs[0]);
  } else {
    const b = selectionBounds();
    if (!b) return;
    center = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  }
  drag = {
    mode: 'rotate',
    center,
    startAngle: angleDegrees(center.x, center.y, wp.x, wp.y),
    items: objs.map((obj) => ({
      ref: obj,
      rotation: obj.rotation || 0,
      center: objectCenter(obj),
      x: obj.x,
      y: obj.y,
    })),
    group: objs.length > 1,
    moved: false,
  };
  updateCursor();
}

function updateRotate(event) {
  const wp = screenToWorld(event.clientX, event.clientY);
  const current = angleDegrees(drag.center.x, drag.center.y, wp.x, wp.y);
  let delta = current - drag.startAngle;
  while (delta > 180) delta -= 360;
  while (delta < -180) delta += 360;

  if (!event.altKey) {
    if (!drag.group) {
      const target = snapDegrees(drag.items[0].rotation + delta, 15);
      delta = target - drag.items[0].rotation;
    } else {
      delta = snapDegrees(delta, 15);
    }
  }

  for (const item of drag.items) {
    const obj = item.ref;
    const newRotation = normalizeDegrees(item.rotation + delta);
    obj.rotation = newRotation;
    if (drag.group) {
      const c = rotatePoint(item.center.x, item.center.y, drag.center.x, drag.center.y, delta);
      obj.x = item.x + (c.x - item.center.x);
      obj.y = item.y + (c.y - item.center.y);
    }
  }
  if (Math.abs(delta) > 0.01) drag.moved = true;
  markContentDirty();
  invalidate();
}

function updateResize(event) {
  const wp = screenToWorld(event.clientX, event.clientY);
  const dx = wp.x - drag.start.x;
  const dy = wp.y - drag.start.y;
  const handle = drag.handle;
  const single = drag.single;
  const min = single ? minSizeFor(single) : 20;

  if (single) {
    const rotation = drag.rotation || 0;
    const localDelta = rotation ? rotateVector(dx, dy, -rotation) : { x: dx, y: dy };
    let rect = resizeRect(drag.origRect, handle, localDelta.x, localDelta.y, min, min);
    if (single.type === 'text') {
      rect.y = drag.origRect.y;
      rect.h = drag.origRect.h;
    }

    if (single.type === 'image' && (event.shiftKey || single.aspectLocked) && handle.length === 2) {
      const ratio = drag.origRect.w / Math.max(1, drag.origRect.h);
      if (Math.abs(rect.w - drag.origRect.w) >= Math.abs(rect.h - drag.origRect.h)) {
        rect.h = rect.w / ratio;
      } else {
        rect.w = rect.h * ratio;
      }
      if (handle.includes('w')) rect.x = drag.origRect.x + drag.origRect.w - rect.w;
      if (handle.includes('n')) rect.y = drag.origRect.y + drag.origRect.h - rect.h;
    }

    applyResizeSingle(single, rect, drag.origRect);
    if (rotation && single.type !== 'text') {
      pinRotatedResize(single, drag.origRect, handle, rotation);
    }
  } else {
    const rect = resizeRect(drag.bbox, handle, dx, dy, min, min);
    applyResizeGroup(drag.items, rect, drag.bbox);
  }

  drag.moved = true;
  markContentDirty();
  invalidate();
}

function fixedPointForHandle(rect, handle) {
  const x = rect.x;
  const y = rect.y;
  const w = rect.w;
  const h = rect.h;
  const midX = x + w / 2;
  const midY = y + h / 2;
  switch (handle) {
    case 'nw':
      return { x: x + w, y: y + h };
    case 'ne':
      return { x, y: y + h };
    case 'se':
      return { x, y };
    case 'sw':
      return { x: x + w, y };
    case 'n':
      return { x: midX, y: y + h };
    case 's':
      return { x: midX, y };
    case 'e':
      return { x, y: midY };
    case 'w':
      return { x: x + w, y: midY };
    default:
      return { x: midX, y: midY };
  }
}

function pinRotatedResize(obj, origRect, handle, rotation) {
  const oldCenter = {
    x: origRect.x + origRect.w / 2,
    y: origRect.y + origRect.h / 2,
  };
  const fixedLocal = fixedPointForHandle(origRect, handle);
  const fixedWorld = rotatePoint(fixedLocal.x, fixedLocal.y, oldCenter.x, oldCenter.y, rotation);
  const b = localBounds(obj);
  const center = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  const newFixedLocal = fixedPointForHandle(b, handle);
  const newFixedWorld = rotatePoint(newFixedLocal.x, newFixedLocal.y, center.x, center.y, rotation);
  obj.x += fixedWorld.x - newFixedWorld.x;
  obj.y += fixedWorld.y - newFixedWorld.y;
}

function resizeRect(bbox, handle, dx, dy, minW, minH) {
  let { x, y, w, h } = bbox;
  if (handle.includes('e')) w += dx;
  if (handle.includes('s')) h += dy;
  if (handle.includes('w')) {
    x += dx;
    w -= dx;
  }
  if (handle.includes('n')) {
    y += dy;
    h -= dy;
  }
  if (w < minW) {
    if (handle.includes('w')) x = bbox.x + bbox.w - minW;
    w = minW;
  }
  if (h < minH) {
    if (handle.includes('n')) y = bbox.y + bbox.h - minH;
    h = minH;
  }
  return { x, y, w, h };
}

function applyResizeSingle(obj, rect, bbox) {
  if (obj.type === 'text') {
    obj.x = rect.x;
    obj.w = Math.max(60, rect.w);
    return;
  }
  if (obj.type === 'line') {
    const sx = bbox.w ? rect.w / bbox.w : 1;
    const sy = bbox.h ? rect.h / bbox.h : 1;
    const x1 = rect.x + (obj.x1 - bbox.x) * sx;
    const y1 = rect.y + (obj.y1 - bbox.y) * sy;
    const x2 = rect.x + (obj.x2 - bbox.x) * sx;
    const y2 = rect.y + (obj.y2 - bbox.y) * sy;
    obj.x1 = x1;
    obj.y1 = y1;
    obj.x2 = x2;
    obj.y2 = y2;
    return;
  }
  if (obj.type === 'stroke') {
    const sx = bbox.w ? rect.w / bbox.w : 1;
    const sy = bbox.h ? rect.h / bbox.h : 1;
    for (const p of obj.points) {
      p.x = rect.x + (p.x - bbox.x) * sx;
      p.y = rect.y + (p.y - bbox.y) * sy;
    }
    return;
  }
  obj.x = rect.x;
  obj.y = rect.y;
  obj.w = Math.max(minSizeFor(obj), rect.w);
  obj.h = Math.max(minSizeFor(obj), rect.h);
}

function applyResizeGroup(items, rect, bbox) {
  const sx = bbox.w ? rect.w / bbox.w : 1;
  const sy = bbox.h ? rect.h / bbox.h : 1;
  const fontScale = Math.sqrt(Math.abs(sx * sy));

  for (const item of items) {
    const obj = item.ref;
    if (item.type === 'stroke') {
      for (let i = 0; i < obj.points.length; i += 1) {
        obj.points[i].x = rect.x + (item.points[i].x - bbox.x) * sx;
        obj.points[i].y = rect.y + (item.points[i].y - bbox.y) * sy;
      }
      obj.width = clamp(item.width * fontScale, 0.5, 80);
      continue;
    }
    if (item.type === 'line') {
      obj.x1 = rect.x + (item.x1 - bbox.x) * sx;
      obj.y1 = rect.y + (item.y1 - bbox.y) * sy;
      obj.x2 = rect.x + (item.x2 - bbox.x) * sx;
      obj.y2 = rect.y + (item.y2 - bbox.y) * sy;
      obj.width = clamp(item.width * fontScale, 0.5, 80);
      continue;
    }
    obj.x = rect.x + (item.x - bbox.x) * sx;
    obj.y = rect.y + (item.y - bbox.y) * sy;
    obj.w = Math.max(8, item.w * sx);
    obj.h = Math.max(8, item.h * sy);
    if (obj.fontSize && item.fontSize) {
      obj.fontSize = clamp(item.fontSize * fontScale, 6, 240);
    }
  }
}

function updateLineEnd(event) {
  const wp = screenToWorld(event.clientX, event.clientY);
  const obj = drag.obj;
  const orig = drag.orig;
  const isStart = drag.handle === 'p1';
  const anchor = isStart ? { x: orig.x2, y: orig.y2 } : { x: orig.x1, y: orig.y1 };
  let target = { x: wp.x, y: wp.y };

  if (event.shiftKey) {
    const angle = Math.atan2(wp.y - anchor.y, wp.x - anchor.x);
    const step = Math.PI / 12;
    const snapped = Math.round(angle / step) * step;
    const len = Math.hypot(wp.x - anchor.x, wp.y - anchor.y);
    target = { x: anchor.x + Math.cos(snapped) * len, y: anchor.y + Math.sin(snapped) * len };
  }

  if (isStart) {
    obj.x1 = target.x;
    obj.y1 = target.y;
  } else {
    obj.x2 = target.x;
    obj.y2 = target.y;
  }
  drag.moved = true;
  markContentDirty();
  invalidate();
}

/* -------------------------------------------------------------------------- */
/* Marquee                                                                    */
/* -------------------------------------------------------------------------- */

function beginMarquee(event, wp) {
  const additive = event.shiftKey;
  drag = {
    mode: 'marquee',
    start: wp,
    additive,
    base: additive ? new Set(state.selection) : new Set(),
    moved: false,
  };
  state.marquee = { x: wp.x, y: wp.y, w: 0, h: 0 };
}

function updateMarquee(event) {
  const wp = screenToWorld(event.clientX, event.clientY);
  const rect = normalizeRect(drag.start.x, drag.start.y, wp.x - drag.start.x, wp.y - drag.start.y);
  state.marquee = rect;
  drag.moved = rect.w > 3 / state.camera.zoom || rect.h > 3 / state.camera.zoom;
  invalidate();
}

function finishMarquee() {
  const m = state.marquee;
  state.marquee = null;
  if (!m) return;
  if (m.w < 3 / state.camera.zoom && m.h < 3 / state.camera.zoom) {
    return;
  }
  const selected = new Set(drag.additive ? drag.base : []);
  for (const obj of state.objects) {
    if (obj.hidden) continue;
    const b = objectBounds(obj);
    const inside = boundsIntersect(b, m);
    const fully = b.x >= m.x && b.y >= m.y && b.x + b.w <= m.x + m.w && b.y + b.h <= m.y + m.h;
    if (obj.type === 'frame' ? fully : inside) selected.add(selectionTargetForLeaf(obj.id));
  }
  const leaves = expandedLeafIds(selected);
  for (const conn of state.connectors) {
    // Connectors follow their endpoints; select them when both ends are in.
    if (leaves.has(conn.from) && leaves.has(conn.to)) selected.add(conn.id);
  }
  setSelection([...selected]);
}

/* -------------------------------------------------------------------------- */
/* Lasso                                                                      */
/* -------------------------------------------------------------------------- */

function beginLasso(event, wp) {
  state.lasso = [{ x: wp.x, y: wp.y }];
  drag = {
    mode: 'lasso',
    points: state.lasso,
    additive: event.shiftKey,
    base: event.shiftKey ? new Set(state.selection) : new Set(),
    moved: false,
  };
  if (!event.shiftKey) clearSelection();
  invalidate();
}

function updateLasso(event) {
  const wp = screenToWorld(event.clientX, event.clientY);
  const points = state.lasso || drag.points;
  const last = points[points.length - 1];
  if (Math.hypot(wp.x - last.x, wp.y - last.y) < 2 / state.camera.zoom) return;
  points.push({ x: wp.x, y: wp.y });
  drag.moved = points.length > 2;
  invalidate();
}

function finishLasso() {
  const points = state.lasso || [];
  state.lasso = null;
  if (points.length < 3) {
    if (!drag.additive) clearSelection();
    return;
  }
  const selected = new Set(drag.additive ? drag.base : []);
  for (const obj of state.objects) {
    if (obj.hidden) continue;
    const b = objectBounds(obj);
    const center = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    const corners = [
      { x: b.x, y: b.y },
      { x: b.x + b.w, y: b.y },
      { x: b.x + b.w, y: b.y + b.h },
      { x: b.x, y: b.y + b.h },
    ];
    const inside =
      pointInPolygon(center.x, center.y, points) ||
      corners.some((p) => pointInPolygon(p.x, p.y, points));
    if (inside) selected.add(selectionTargetForLeaf(obj.id));
  }
  const leaves = expandedLeafIds(selected);
  for (const conn of state.connectors) {
    if (leaves.has(conn.from) && leaves.has(conn.to)) selected.add(conn.id);
  }
  setSelection([...selected]);
}

/* -------------------------------------------------------------------------- */
/* Shape / frame / line drawing                                               */
/* -------------------------------------------------------------------------- */

function beginShapeDraw(event, wp) {
  const kind = state.presets.shape.kind;
  clearSelection();

  if (kind === 'line' || kind === 'arrow') {
    const line = createLine(wp.x, wp.y, wp.x, wp.y, {
      color: state.presets.shape.stroke,
      width: state.presets.shape.strokeWidth,
      arrowEnd: kind === 'arrow',
    });
    addObject(line);
    setSelection([line.id]);
    drag = { mode: 'draw-line', obj: line, start: wp, moved: false };
    return;
  }

  const shape = createShape(kind, wp.x, wp.y, 0, 0);
  addObject(shape);
  setSelection([shape.id]);
  drag = { mode: 'draw-shape', obj: shape, start: wp, moved: false };
}

function beginFrameDraw(event, wp) {
  clearSelection();
  const frame = createFrame(wp.x, wp.y, 0, 0);
  addObject(frame);
  setSelection([frame.id]);
  drag = { mode: 'draw-frame', obj: frame, start: wp, moved: false };
}

function updateShapeDraw(event) {
  const wp = screenToWorld(event.clientX, event.clientY);
  const obj = drag.obj;
  const rect = normalizeRect(drag.start.x, drag.start.y, wp.x - drag.start.x, wp.y - drag.start.y);
  obj.x = rect.x;
  obj.y = rect.y;
  obj.w = rect.w;
  obj.h = rect.h;
  drag.moved = rect.w > 2 || rect.h > 2;
  markContentDirty();
  invalidate();
}

function updateLineDraw(event) {
  const wp = screenToWorld(event.clientX, event.clientY);
  const obj = drag.obj;
  let x2 = wp.x;
  let y2 = wp.y;
  if (event.shiftKey) {
    const angle = Math.atan2(wp.y - drag.start.y, wp.x - drag.start.x);
    const step = Math.PI / 12;
    const snapped = Math.round(angle / step) * step;
    const len = Math.hypot(wp.x - drag.start.x, wp.y - drag.start.y);
    x2 = drag.start.x + Math.cos(snapped) * len;
    y2 = drag.start.y + Math.sin(snapped) * len;
  }
  obj.x2 = x2;
  obj.y2 = y2;
  drag.moved = Math.hypot(x2 - obj.x1, y2 - obj.y1) > 3;
  markContentDirty();
  invalidate();
}

function finishShapeDraw() {
  const { obj, mode } = drag;
  const isShape = mode === 'draw-shape';
  const isFrame = mode === 'draw-frame';

  if (isShape || isFrame) {
    const tooSmall = obj.w < 8 && obj.h < 8;
    if (tooSmall) {
      const size = isFrame ? FRAME_SIZE : SHAPE_SIZE;
      obj.x = drag.start.x - size.w / 2;
      obj.y = drag.start.y - size.h / 2;
      obj.w = size.w;
      obj.h = size.h;
    }
    if (isFrame) {
      obj.name = `Frame ${state.objects.filter((o) => o.type === 'frame').length}`;
      assignObjectsToFrame(obj);
      assignFrameMembership(obj);
    } else {
      assignFrameMembership(obj);
    }
  }

  if (mode === 'draw-line') {
    const len = Math.hypot(obj.x2 - obj.x1, obj.y2 - obj.y1);
    if (len < 8) {
      removeIds([obj.id]);
      setSelection([]);
      return;
    }
  }

  commit();
  setSelection([obj.id]);
}

/* -------------------------------------------------------------------------- */
/* Freehand pen                                                               */
/* -------------------------------------------------------------------------- */

function beginStroke(wp, event) {
  clearSelection();
  const pen = event?.pointerType === 'pen';
  const pressure = pen ? clamp(event.pressure ?? 0.5, 0.05, 1) : null;
  const stroke = createStroke([pressure == null ? wp : { ...wp, p: pressure }], {
    color: state.presets.stroke.color,
    width: state.presets.stroke.width,
    pressure: pen,
  });
  state.liveStroke = stroke;
  drag = { mode: 'draw-stroke', obj: stroke, last: wp, moved: false, pen };
  invalidate();
}

function updateStroke(event) {
  const stroke = drag.obj;
  const minDist = 0.8 / state.camera.zoom;
  const events = typeof event.getCoalescedEvents === 'function'
    ? event.getCoalescedEvents()
    : [event];
  for (const item of events.length ? events : [event]) {
    const wp = screenToWorld(item.clientX, item.clientY);
    const last = drag.last;
    if (Math.hypot(wp.x - last.x, wp.y - last.y) < minDist) continue;
    const point = { x: wp.x, y: wp.y };
    if (drag.pen) point.p = clamp(item.pressure ?? 0.5, 0.05, 1);
    stroke.points.push(point);
    drag.last = wp;
    drag.moved = true;
  }
  invalidate();
}

/* -------------------------------------------------------------------------- */
/* Eraser                                                                     */
/* -------------------------------------------------------------------------- */

function queueErase(wp) {
  if (!drag || drag.mode !== 'erase') return;
  drag.pending.push(wp);
  if (eraseRaf) return;
  eraseRaf = requestAnimationFrame(() => {
    eraseRaf = 0;
    processErasePending();
  });
}

function processErasePending() {
  if (!drag || drag.mode !== 'erase') return;
  const pending = drag.pending?.splice(0) || [];
  if (!pending.length) return;
  let last = drag.last;
  for (const wp of pending) {
    const dist = Math.hypot(wp.x - last.x, wp.y - last.y);
    const step = Math.max(2, drag.radius / 2);
    const steps = Math.min(40, Math.ceil(dist / step));
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      eraseAt({ x: last.x + (wp.x - last.x) * t, y: last.y + (wp.y - last.y) * t }, drag);
    }
    last = wp;
  }
  drag.last = last;
  flushErase(drag);
}

function eraseAt(wp, drag) {
  const { radius } = drag;
  const candidates = querySpatial(
    wp.x - radius,
    wp.y - radius,
    radius * 2,
    radius * 2,
  );

  for (const { obj } of candidates) {
    if (obj.type === 'frame' || drag.removed.has(obj.id)) continue;

    if (obj.type === 'stroke') {
      const segments = splitStroke(obj, wp.x, wp.y, radius);
      if (segments) {
        drag.removed.add(obj.id);
        for (const segment of segments) drag.added.push(segment);
      }
      continue;
    }

    if (obj.type === 'line') {
      if (distanceToSegment(wp.x, wp.y, obj.x1, obj.y1, obj.x2, obj.y2) <= radius + obj.width / 2) {
        drag.removed.add(obj.id);
      }
      continue;
    }

    const b = objectBounds(obj);
    if (
      wp.x >= b.x - radius &&
      wp.x <= b.x + b.w + radius &&
      wp.y >= b.y - radius &&
      wp.y <= b.y + b.h + radius
    ) {
      drag.removed.add(obj.id);
    }
  }
}

function flushErase(drag) {
  if (!drag.removed.size && !drag.added.length) return;
  const removed = drag.removed;
  const added = drag.added;
  state.objects = state.objects.filter((obj) => !removed.has(obj.id)).concat(added);
  const ids = new Set(state.objects.map((obj) => obj.id));
  state.connectors = state.connectors.filter((conn) => ids.has(conn.from) && ids.has(conn.to));
  for (const id of [...state.selection]) if (!ids.has(id)) state.selection.delete(id);
  drag.added.length = 0;
  drag.removed.clear();
  // The index still holds the pre-split objects; rebuild it so the next move
  // sees the segments we just created.
  invalidateSpatial();
  drag.changed = true;
  markContentDirty();
  invalidate();
}

function splitStroke(stroke, x, y, radius) {
  const points = stroke.points;
  let touched = false;
  const remaining = [];
  let current = [];

  for (const point of points) {
    const hit = Math.hypot(point.x - x, point.y - y) <= radius + stroke.width / 2;
    if (hit) {
      touched = true;
      if (current.length > 0) {
        remaining.push(current);
        current = [];
      }
    } else {
      const kept = { x: point.x, y: point.y };
      if (point.p != null) kept.p = point.p;
      current.push(kept);
    }
  }
  if (current.length > 0) remaining.push(current);
  if (!touched) return null;

  const segments = [];
  for (let i = 0; i < remaining.length; i += 1) {
    const pts = remaining[i];
    if (pts.length === 0) continue;
    const seg = deepClone(stroke);
    if (i === 0) seg.id = stroke.id;
    else seg.id = newObjectId();
    seg.points = pts;
    segments.push(seg);
  }
  return segments;
}

/* -------------------------------------------------------------------------- */
/* Connectors                                                                 */
/* -------------------------------------------------------------------------- */

function beginConnect(event, wp) {
  const hit = hitTest(wp.x, wp.y);
  if (!hit || hit.kind !== 'object') return;
  const obj = hit.object;

  let fromSide = 'auto';
  for (const point of attachPointsFor(obj)) {
    const p = worldToScreen(point.x, point.y);
    if (Math.hypot(event.clientX - p.x, event.clientY - p.y) <= 10) {
      fromSide = point.side;
      break;
    }
  }

  drag = { mode: 'connect', fromId: obj.id, fromSide };
  state.connectDraft = { fromId: obj.id, fromSide, x2: wp.x, y2: wp.y };
  state.connectionTargetId = null;
  if (!state.selection.has(obj.id)) setSelection([obj.id]);
  invalidate();
}

function updateConnect(event) {
  const wp = screenToWorld(event.clientX, event.clientY);
  if (state.connectDraft) {
    state.connectDraft.x2 = wp.x;
    state.connectDraft.y2 = wp.y;
  }
  const hit = hitTest(wp.x, wp.y);
  if (hit?.kind === 'object' && hit.object.id !== drag.fromId) {
    state.connectionTargetId = hit.object.id;
  } else {
    state.connectionTargetId = null;
  }
  invalidate();
}

function finishConnect() {
  const draft = state.connectDraft;
  const targetId = state.connectionTargetId;
  const fromId = draft?.fromId;
  state.connectDraft = null;
  state.connectionTargetId = null;

  if (fromId && targetId) {
    const conn = createConnector(fromId, targetId, {
      fromSide: draft.fromSide,
    });
    addConnector(conn);
    setSelection([conn.id]);
    commit();
  } else {
    invalidate();
  }
}

/* -------------------------------------------------------------------------- */
/* Brush cursor                                                               */
/* -------------------------------------------------------------------------- */

function ensureBrushCursor() {
  if (brushCursor) return brushCursor;
  brushCursor = document.createElement('div');
  brushCursor.className = 'brush-cursor';
  brushCursor.setAttribute('aria-hidden', 'true');
  document.getElementById('app').appendChild(brushCursor);
  return brushCursor;
}

function hideBrushCursor() {
  brushCursor?.classList.remove('is-visible');
}

function updateBrushCursor(clientX, clientY) {
  const tool = state.tool;
  if (!state.pointerInside || (tool !== 'pen' && tool !== 'eraser')) {
    hideBrushCursor();
    return;
  }
  const el = ensureBrushCursor();
  brushCursorPos = { x: clientX, y: clientY };
  const eraser = tool === 'eraser';
  const size = eraser
    ? 28
    : Math.max(8, (state.presets.stroke.width || 2) * state.camera.zoom + 4);
  el.style.width = `${size}px`;
  el.style.height = `${size}px`;
  el.style.transform = `translate3d(${clientX - size / 2}px, ${clientY - size / 2}px, 0)`;
  el.classList.toggle('is-eraser', eraser);
  el.classList.add('is-visible');
}

function syncBrushCursor() {
  if (!state.pointerInside) {
    hideBrushCursor();
    return;
  }
  updateBrushCursor(brushCursorPos.x, brushCursorPos.y);
}

/* -------------------------------------------------------------------------- */
/* Pointer move / up                                                          */
/* -------------------------------------------------------------------------- */

function onPointerMove(event) {
  if (event.target === canvas || drag) {
    brushCursorPos = { x: event.clientX, y: event.clientY };
    updateBrushCursor(event.clientX, event.clientY);
  }
  state.pointer = screenToWorld(event.clientX, event.clientY);

  if (event.pointerType === 'touch' && touchPointers.has(event.pointerId)) {
    touchPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (longPressStart) {
      const moved = Math.hypot(event.clientX - longPressStart.x, event.clientY - longPressStart.y);
      if (moved > 9) clearLongPress();
    }
    if (pinch && touchPointers.size >= 2) {
      updatePinch();
      return;
    }
  }

  if (drag) {
    switch (drag.mode) {
      case 'pan': {
        state.camera.x = drag.x + (event.clientX - drag.sx);
        state.camera.y = drag.y + (event.clientY - drag.sy);
        emit('view');
        break;
      }
      case 'move':
        updateMove(event);
        break;
      case 'resize':
        updateResize(event);
        break;
      case 'rotate':
        updateRotate(event);
        break;
      case 'line-end':
        updateLineEnd(event);
        break;
      case 'marquee':
        updateMarquee(event);
        break;
      case 'lasso':
        updateLasso(event);
        break;
      case 'draw-shape':
      case 'draw-frame':
        updateShapeDraw(event);
        break;
      case 'draw-line':
        updateLineDraw(event);
        break;
      case 'draw-stroke':
        updateStroke(event);
        break;
      case 'erase': {
        const wp = screenToWorld(event.clientX, event.clientY);
        queueErase(wp);
        break;
      }
      case 'connect':
        updateConnect(event);
        break;
      case 'waypoint': {
        const wp = screenToWorld(event.clientX, event.clientY);
        const point = drag.conn.waypoints?.[drag.index];
        if (point) {
          point.x = wp.x;
          point.y = wp.y;
          drag.moved = true;
          markContentDirty();
          invalidate();
        }
        break;
      }
      case 'connector-label': {
        const wp = screenToWorld(event.clientX, event.clientY);
        const route = connectorRoute(drag.conn);
        if (route) {
          const anchor = connectorLabelPoint(route);
          drag.conn.labelOffset = {
            x: wp.x - drag.grabX - anchor.x,
            y: wp.y - drag.grabY - anchor.y,
          };
          drag.moved = true;
          markContentDirty();
          invalidate();
        }
        break;
      }
      default:
        break;
    }
    return;
  }

  if (event.target !== canvas) return;
  hoverEvent = { clientX: event.clientX, clientY: event.clientY };
  if (!hoverRaf) {
    hoverRaf = requestAnimationFrame(() => {
      hoverRaf = 0;
      if (!hoverEvent || drag) return;
      updateHover(hoverEvent.clientX, hoverEvent.clientY);
    });
  }
}

function updateHover(sx, sy) {
  const wp = screenToWorld(sx, sy);
  const labelHit = hitConnectorLabel(sx, sy);
  if (labelHit) {
    let changed = false;
    if (state.hoverHandle !== 'connector-label') {
      state.hoverHandle = 'connector-label';
      changed = true;
    }
    if (state.hover) {
      state.hover = null;
      changed = true;
    }
    updateCursor();
    if (changed) invalidate();
    return;
  }
  const handle = hitConnectorHandle(sx, sy) || hitHandle(sx, sy);
  let changed = false;

  if (handle) {
    if (state.hoverHandle !== handle.name) {
      state.hoverHandle = handle.name;
      changed = true;
    }
    if (state.hover) {
      state.hover = null;
      changed = true;
    }
  } else {
    if (state.hoverHandle) {
      state.hoverHandle = null;
      changed = true;
    }
    const hit = hitTest(wp.x, wp.y);
    const next = hit ? { kind: hit.kind, id: hit.id } : null;
    const prev = state.hover;
    if ((next?.id || null) !== (prev?.id || null) || (next?.kind || null) !== (prev?.kind || null)) {
      state.hover = next;
      changed = true;
    }
  }

  updateCursor();
  if (changed) invalidate();
}

function onPointerUp(event) {
  if (event?.pointerType === 'touch') {
    clearLongPress();
    touchPointers.delete(event.pointerId);
    if (pinch) {
      if (touchPointers.size < 2) pinch = null;
      updateCursor();
      return;
    }
  }
  if (!drag) return;
  finishDrag();
}

function finishDrag() {
  if (!drag) return;
  const mode = drag.mode;

  switch (mode) {
    case 'move':
      syncMembership(drag.items, 'move');
      if (drag.moved) commit();
      break;
    case 'resize':
      syncMembership(drag.items, 'move');
      if (drag.moved) commit();
      break;
    case 'rotate':
      if (drag.moved) {
        for (const item of drag.items || []) {
          if (item.ref?.type === 'frame') {
            const delta = normalizeDegrees((item.ref.rotation || 0) - (item.rotation || 0));
            if (delta) bakeFrameRotation(item.ref, delta);
          }
        }
        commit();
      }
      break;
    case 'line-end':
      assignFrameMembership(drag.obj);
      if (drag.moved) commit();
      break;
    case 'marquee':
      finishMarquee();
      break;
    case 'lasso':
      finishLasso();
      break;
    case 'draw-shape':
    case 'draw-frame':
    case 'draw-line':
      finishShapeDraw();
      break;
    case 'draw-stroke': {
      state.liveStroke = null;
      if (state.presets.stroke.smart) {
        const converted = smartConvertStroke(drag.obj);
        if (converted) {
          addObject(converted);
          setSelection([converted.id]);
          markContentDirty();
          invalidate();
          commit();
          break;
        }
      }
      addObject(drag.obj);
      assignFrameMembership(drag.obj);
      markContentDirty();
      invalidate();
      commit();
      break;
    }
    case 'erase':
      if (eraseRaf) {
        cancelAnimationFrame(eraseRaf);
        eraseRaf = 0;
      }
      processErasePending();
      if (drag.changed) commit();
      break;
    case 'connect':
      finishConnect();
      break;
    case 'waypoint':
      if (drag.moved) commit();
      break;
    case 'connector-label':
      if (drag.moved) commit();
      break;
    default:
      break;
  }

  const wasDrawingTool = mode === 'draw-shape' || mode === 'draw-frame' || mode === 'draw-line';
  const wasLasso = mode === 'lasso';

  state.guides = [];
  drag = null;
  if (wasDrawingTool || wasLasso) setTool('select');
  updateCursor();
  invalidate();
}

/**
 * Keeps frame membership in sync after moving/resizing. Objects that belong to
 * a frame that is moving with them keep their membership, even if another frame
 * happens to overlap underneath.
 */
function syncMembership(items = [], reason) {
  const movedFrames = new Set();
  for (const item of items) {
    if (item.ref?.type === 'frame') movedFrames.add(item.ref.id);
  }
  for (const item of items) {
    const obj = item.ref;
    if (!obj) continue;
    if (obj.frameId && movedFrames.has(obj.frameId)) continue;
    assignFrameMembership(obj);
  }
}

/* -------------------------------------------------------------------------- */
/* Misc events                                                                */
/* -------------------------------------------------------------------------- */

function onDoubleClick(event) {
  if (hasModal()) return;
  if (isEditing()) return;
  const wp = screenToWorld(event.clientX, event.clientY);
  const hit = hitTest(wp.x, wp.y);
  if (hit?.kind === 'object') {
    const obj = hit.object;
    if (obj.type === 'comment') {
      setSelection([obj.id]);
      openCommentThread(obj);
      return;
    }
    if (obj.type === 'embed') {
      openEmbed(obj);
      return;
    }
    const link = richLinkAtPoint(obj, wp.x, wp.y);
    if (link) {
      event.preventDefault();
      window.open(link, '_blank', 'noopener,noreferrer');
      return;
    }
    if (obj.locked) {
      toast('This object is locked');
      return;
    }
    if (obj.type === 'table') {
      setSelection([obj.id]);
      openInlineTableEditor(obj);
      return;
    }
    if (obj.type === 'poll') {
      setSelection([obj.id]);
      openInlinePollEditor(obj);
      return;
    }
    if (obj.type === 'kanban') {
      setSelection([obj.id]);
      openInlineKanbanEditor(obj);
      return;
    }
    if (obj.type === 'card') {
      setSelection([obj.id]);
      openInlineCardEditor(obj);
      return;
    }
    if (obj.type === 'mindmap') {
      setSelection([obj.id]);
      openInlineMindmapEditor(obj);
      return;
    }
    if (obj.type === 'file') {
      openFileAttachment(obj);
      return;
    }
    setTool('select');
    if (obj.groupId && state.groupScope !== obj.groupId) {
      enterGroupScope(obj.id);
      setSelection([obj.id]);
      return;
    }
    if (['sticky', 'text', 'shape', 'frame'].includes(obj.type)) {
      setSelection([obj.id]);
      startEditing(obj.id);
    }
    return;
  }
  if (hit?.kind === 'connector') return;

  setTool('select');
  const sticky = createSticky(wp.x, wp.y);
  addObject(sticky);
  setSelection([sticky.id]);
  commit();
  startEditing(sticky.id);
}

function onContextMenu(event) {
  event.preventDefault();
  if (hasModal()) return;
  if (isEditing()) commitEditing();
  const wp = screenToWorld(event.clientX, event.clientY);
  const hit = hitTest(wp.x, wp.y);
  if (hit) {
    if (hit.kind === 'object') {
      const targetId = selectionTargetForLeaf(hit.object.id);
      if (!state.selection.has(targetId)) setSelection([targetId]);
    } else if (!state.selection.has(hit.id)) {
      setSelection([hit.id]);
    }
  }
  showContextMenu(event.clientX, event.clientY, hit);
}

function onWheel(event) {
  if (hasModal()) return;
  event.preventDefault();
  stopCameraAnimation();

  const lineFactor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1;
  const dx = event.deltaX * lineFactor;
  const dy = event.deltaY * lineFactor;

  if (event.ctrlKey || event.metaKey) {
    const factor = Math.exp(-dy * 0.0022);
    zoomAt(event.clientX, event.clientY, factor);
    return;
  }

  if (event.shiftKey) {
    emitPan(-dy, 0);
  } else {
    emitPan(-dx, -dy);
  }
}

function emitPan(dx, dy) {
  state.camera.x += dx;
  state.camera.y += dy;
  emit('view');
}

function onSpaceDown(event) {
  if (event.code !== 'Space') return;
  if (hasModal() || isEditableTarget()) return;
  if (document.activeElement?.tagName === 'BUTTON') return;
  if (spaceHeld) return;
  spaceHeld = true;
  state.spaceDown = true;
  event.preventDefault();
  updateCursor();
}

function onSpaceUp(event) {
  if (event.code !== 'Space') return;
  spaceHeld = false;
  state.spaceDown = false;
  updateCursor();
}

/* -------------------------------------------------------------------------- */
/* Cursor + cancellation                                                      */
/* -------------------------------------------------------------------------- */

function updateCursor() {
  if (!canvas) return;
  if (drag) {
    if (drag.mode === 'pan') {
      canvas.style.cursor = 'grabbing';
      return;
    }
    if (drag.mode === 'resize' || drag.mode === 'line-end') {
      canvas.style.cursor = HANDLE_CURSORS[drag.handle] || 'default';
      return;
    }
    if (drag.mode === 'rotate') {
      canvas.style.cursor = 'grabbing';
      return;
    }
    if (drag.mode === 'move') {
      canvas.style.cursor = 'move';
      return;
    }
    if (drag.mode === 'connect') {
      canvas.style.cursor = 'crosshair';
      return;
    }
    if (drag.mode === 'waypoint') {
      canvas.style.cursor = 'grabbing';
      return;
    }
    if (drag.mode === 'connector-label') {
      canvas.style.cursor = 'grabbing';
      return;
    }
  }
  if (spaceHeld || state.tool === 'pan') {
    canvas.style.cursor = spaceHeld || state.tool === 'pan' ? 'grab' : 'default';
    return;
  }
  if (state.tool === 'eraser') {
    canvas.style.cursor = state.pointerInside ? 'none' : 'default';
    return;
  }
  if (pinch) {
    canvas.style.cursor = 'grabbing';
    return;
  }
  if (state.hoverHandle) {
    canvas.style.cursor = String(state.hoverHandle).startsWith('waypoint') || state.hoverHandle === 'connector-label'
      ? 'move'
      : HANDLE_CURSORS[state.hoverHandle] || 'default';
    return;
  }
  if (state.tool === 'select') {
    canvas.style.cursor = state.hover ? 'move' : 'default';
    return;
  }
  if (state.tool === 'text') {
    canvas.style.cursor = 'text';
    return;
  }
  if (state.tool === 'pen') {
    canvas.style.cursor = state.pointerInside ? 'none' : 'default';
    return;
  }
  canvas.style.cursor = 'crosshair';
}

export function cancelInteraction() {
  if (eraseRaf) {
    cancelAnimationFrame(eraseRaf);
    eraseRaf = 0;
  }
  if (!drag) {
    if (state.connectDraft) {
      state.connectDraft = null;
      state.connectionTargetId = null;
      invalidate();
    }
    return;
  }

  const mode = drag.mode;
  if (mode === 'move' || mode === 'resize' || mode === 'line-end') {
    for (const item of drag.items || []) restoreSnapshot(item);
    if (drag.obj && mode === 'line-end') {
      drag.obj.x1 = drag.orig.x1;
      drag.obj.y1 = drag.orig.y1;
      drag.obj.x2 = drag.orig.x2;
      drag.obj.y2 = drag.orig.y2;
    }
  } else if (mode === 'rotate') {
    for (const item of drag.items || []) {
      item.ref.rotation = item.rotation;
      item.ref.x = item.x;
      item.ref.y = item.y;
    }
  } else if (mode === 'draw-shape' || mode === 'draw-frame' || mode === 'draw-line' || mode === 'draw-stroke') {
    removeIds([drag.obj.id]);
    state.selection.delete(drag.obj.id);
  } else if (mode === 'erase') {
    if (drag.changed) commit();
  } else if (mode === 'connect') {
    state.connectDraft = null;
    state.connectionTargetId = null;
  } else if (mode === 'marquee') {
    state.marquee = null;
  } else if (mode === 'lasso') {
    state.lasso = null;
  } else if (mode === 'waypoint') {
    const point = drag.conn.waypoints?.[drag.index];
    if (drag.added) {
      drag.conn.waypoints.splice(drag.index, 1);
    } else if (point) {
      point.x = drag.orig.x;
      point.y = drag.orig.y;
    }
  } else if (mode === 'connector-label') {
    if (drag.orig) drag.conn.labelOffset = { ...drag.orig };
    else drag.conn.labelOffset = null;
  }

  state.guides = [];
  drag = null;
  updateCursor();
  emit('selection');
  invalidate();
}

export function isDragging() {
  return Boolean(drag);
}

export function panBoard(dx, dy) {
  emitPan(dx, dy);
}

export function zoomAtPoint(x, y, factor) {
  zoomAt(x, y, factor);
}

export function screenPointToWorld(x, y) {
  return screenToWorld(x, y);
}

export function viewportWorldRect() {
  return visibleWorldRect();
}

/* -------------------------------------------------------------------------- */
/* Frame rotation baking                                                      */
/* -------------------------------------------------------------------------- */

function bakeFrameRotation(frame, delta) {
  const cx = frame.x + frame.w / 2;
  const cy = frame.y + frame.h / 2;
  for (const child of frameChildren(frame)) {
    if (child.locked) continue;
    if (child.type === 'stroke' && Array.isArray(child.points)) {
      for (const point of child.points) {
        const rotated = rotatePoint(point.x, point.y, cx, cy, delta);
        point.x = rotated.x;
        point.y = rotated.y;
      }
      continue;
    }
    if (child.type === 'line') {
      const a = rotatePoint(child.x1, child.y1, cx, cy, delta);
      const b = rotatePoint(child.x2, child.y2, cx, cy, delta);
      child.x1 = a.x;
      child.y1 = a.y;
      child.x2 = b.x;
      child.y2 = b.y;
      continue;
    }
    const center = objectCenter(child);
    const rotated = rotatePoint(center.x, center.y, cx, cy, delta);
    child.x += rotated.x - center.x;
    child.y += rotated.y - center.y;
    if (supportsRotation(child)) {
      child.rotation = normalizeDegrees((child.rotation || 0) + delta);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Smart drawing                                                              */
/* -------------------------------------------------------------------------- */

function smartConvertStroke(stroke) {
  const points = stroke.points;
  if (!points || points.length < 4) return null;
  const bounds = objectBounds(stroke);
  if (!bounds) return null;
  const diag = Math.hypot(bounds.w, bounds.h);
  if (diag < 28) return null;
  const first = points[0];
  const last = points[points.length - 1];
  const chord = Math.hypot(last.x - first.x, last.y - first.y);
  let length = 0;
  let maxDeviation = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    length += Math.hypot(b.x - a.x, b.y - a.y);
    maxDeviation = Math.max(
      maxDeviation,
      distanceToSegment(points[i].x, points[i].y, first.x, first.y, last.x, last.y),
    );
  }

  if (chord > diag * 0.55 && maxDeviation < Math.max(7, diag * 0.075) && length / Math.max(1, chord) < 1.35) {
    return createLine(first.x, first.y, last.x, last.y, {
      color: stroke.color,
      width: stroke.width,
      arrowEnd: false,
    });
  }

  if (chord > diag * 0.3) return null;

  const cx = bounds.x + bounds.w / 2;
  const cy = bounds.y + bounds.h / 2;
  const radii = points.map((point) => Math.hypot(point.x - cx, point.y - cy));
  const mean = radii.reduce((sum, value) => sum + value, 0) / radii.length;
  let variance = 0;
  for (const radius of radii) variance += (radius - mean) ** 2;
  const deviation = Math.sqrt(variance / radii.length);
  const aspect = bounds.w / Math.max(1, bounds.h);
  if (mean > 0 && deviation / mean < 0.22 && aspect > 0.72 && aspect < 1.38) {
    return createShape('ellipse', bounds.x, bounds.y, bounds.w, bounds.h, {
      fill: 'transparent',
      stroke: stroke.color,
      strokeWidth: Math.min(6, Math.max(1.5, stroke.width)),
    });
  }

  const simplified = simplifyStroke(points, Math.max(5, diag * 0.035));
  if (simplified.length >= 4 && simplified.length <= 6) {
    return createShape('rect', bounds.x, bounds.y, bounds.w, bounds.h, {
      fill: 'transparent',
      stroke: stroke.color,
      strokeWidth: Math.min(6, Math.max(1.5, stroke.width)),
    });
  }

  return null;
}

function simplifyStroke(points, epsilon) {
  if (points.length < 3) return points.map((point) => ({ x: point.x, y: point.y }));
  const first = points[0];
  const last = points[points.length - 1];
  let index = -1;
  let maxDistance = 0;
  for (let i = 1; i < points.length - 1; i += 1) {
    const distance = distanceToSegment(points[i].x, points[i].y, first.x, first.y, last.x, last.y);
    if (distance > maxDistance) {
      maxDistance = distance;
      index = i;
    }
  }
  if (maxDistance > epsilon && index > 0) {
    const left = simplifyStroke(points.slice(0, index + 1), epsilon);
    const right = simplifyStroke(points.slice(index), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [{ x: first.x, y: first.y }, { x: last.x, y: last.y }];
}

