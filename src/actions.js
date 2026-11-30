/* Multi-object actions: align, distribute, sticky presets and conversions. */

import {
  state,
  selectedObjects,
  topLevelId,
} from './state.js';
import {
  objectBounds,
  unionBounds,
  frameChildren,
  moveObjects,
  createText,
  createShape,
  minSizeFor,
} from './board.js';
import { commit } from './history.js';
import { toast } from './ui/toast.js';

/** Top-level groups/leaves, with frame contents included as one moving unit. */
export function selectionUnits() {
  const map = new Map();
  const claimed = new Set();
  for (const obj of selectedObjects()) {
    if (obj.hidden) continue;
    const unitId = topLevelId(obj.id);
    if (!map.has(unitId)) map.set(unitId, []);
    map.get(unitId).push(obj);
    claimed.add(obj.id);
  }
  for (const leaves of map.values()) {
    for (const obj of [...leaves]) {
      if (obj.type !== 'frame') continue;
      for (const child of frameChildren(obj)) {
        if (claimed.has(child.id) || child.hidden) continue;
        leaves.push(child);
        claimed.add(child.id);
      }
    }
  }
  return [...map.values()];
}

function unitBounds(leaves) {
  return unionBounds(leaves.map((obj) => objectBounds(obj)));
}

function translateUnit(leaves, dx, dy) {
  if (!dx && !dy) return;
  moveObjects(leaves, dx, dy);
}

export function alignSelection(mode) {
  const units = selectionUnits();
  if (units.length < 2) {
    toast('Select at least two items to align');
    return;
  }
  const reference = unionBounds(units.map(unitBounds));
  if (!reference) return;
  for (const leaves of units) {
    const b = unitBounds(leaves);
    let dx = 0;
    let dy = 0;
    if (mode === 'left') dx = reference.x - b.x;
    else if (mode === 'center') dx = reference.x + reference.w / 2 - (b.x + b.w / 2);
    else if (mode === 'right') dx = reference.x + reference.w - (b.x + b.w);
    else if (mode === 'top') dy = reference.y - b.y;
    else if (mode === 'middle') dy = reference.y + reference.h / 2 - (b.y + b.h / 2);
    else if (mode === 'bottom') dy = reference.y + reference.h - (b.y + b.h);
    translateUnit(leaves, dx, dy);
  }
  commit();
}

export function distributeSelection(axis) {
  const units = selectionUnits();
  if (units.length < 3) {
    toast('Select at least three items to distribute');
    return;
  }
  const entries = units
    .map((leaves) => ({ leaves, b: unitBounds(leaves) }))
    .filter((entry) => entry.b)
    .sort((a, b) => (axis === 'x' ? a.b.x - b.b.x : a.b.y - b.b.y));
  if (entries.length < 3) return;

  const first = entries[0];
  const last = entries[entries.length - 1];
  const start = axis === 'x' ? first.b.x : first.b.y;
  const end = axis === 'x' ? last.b.x + last.b.w : last.b.y + last.b.h;
  const totalSize = entries.reduce((sum, entry) => sum + (axis === 'x' ? entry.b.w : entry.b.h), 0);
  const gap = (end - start - totalSize) / (entries.length - 1);
  let cursor = start;
  for (const entry of entries) {
    const current = axis === 'x' ? entry.b.x : entry.b.y;
    const delta = cursor - current;
    translateUnit(entry.leaves, axis === 'x' ? delta : 0, axis === 'y' ? delta : 0);
    cursor += (axis === 'x' ? entry.b.w : entry.b.h) + gap;
  }
  commit();
}

const STICKY_PRESETS = {
  s: { w: 160, h: 160 },
  m: { w: 200, h: 200 },
  l: { w: 260, h: 260 },
  xl: { w: 320, h: 320 },
};

export function setStickySize(size) {
  const preset = STICKY_PRESETS[size];
  if (!preset) return;
  const stickies = selectedObjects().filter((obj) => obj.type === 'sticky' && !obj.locked);
  if (!stickies.length) {
    toast('Select a sticky note first');
    return;
  }
  for (const obj of stickies) {
    const cx = obj.x + obj.w / 2;
    const cy = obj.y + obj.h / 2;
    obj.w = preset.w;
    obj.h = preset.h;
    obj.x = cx - preset.w / 2;
    obj.y = cy - preset.h / 2;
  }
  commit();
}

export function convertSticky(type) {
  const stickies = selectedObjects().filter((obj) => obj.type === 'sticky' && !obj.locked);
  if (!stickies.length) {
    toast('Select a sticky note first');
    return;
  }
  const replacements = [];
  for (const sticky of stickies) {
    const index = state.objects.indexOf(sticky);
    if (index < 0) continue;
    let converted;
    if (type === 'text') {
      converted = createText(sticky.x + 6, sticky.y + 6, {
        w: Math.max(80, sticky.w - 12),
        text: sticky.text,
        color: sticky.textColor || '#1A1A1A',
        fontSize: sticky.fontSize || 16,
        align: sticky.align === 'center' ? 'center' : sticky.align,
      });
    } else {
      converted = createShape('round', sticky.x, sticky.y, sticky.w, sticky.h, {
        fill: sticky.fill,
        stroke: 'transparent',
        strokeWidth: 0,
        textColor: sticky.textColor,
        fontSize: sticky.fontSize,
      });
      converted.text = sticky.text;
      converted.align = sticky.align || 'center';
    }
    converted.rotation = sticky.rotation || 0;
    converted.frameId = sticky.frameId;
    converted.tags = sticky.tags || [];
    converted.rich = sticky.rich || '';
    converted.fontFamily = sticky.fontFamily || 'sans';
    converted.lineHeight = sticky.lineHeight || 1.35;
    state.objects[index] = converted;

    // Keep group membership and connectors attached to the converted object.
    const group = state.groups.find((g) => g.id === sticky.groupId);
    if (group) {
      group.childIds = group.childIds.map((id) => (id === sticky.id ? converted.id : id));
      converted.groupId = group.id;
    } else {
      delete converted.groupId;
    }
    for (const conn of state.connectors) {
      if (conn.from === sticky.id) conn.from = converted.id;
      if (conn.to === sticky.id) conn.to = converted.id;
    }
    replacements.push(converted.id);
  }
  state.selection.clear();
  for (const id of replacements) state.selection.add(id);
  commit();
}

export function resizeSelectionBy(dw, dh) {
  let changed = false;
  for (const obj of selectedObjects()) {
    if (obj.locked || obj.hidden) continue;
    if (!['sticky', 'text', 'shape', 'image', 'frame', 'embed', 'sticker'].includes(obj.type)) continue;
    const min = minSizeFor(obj) || 20;
    if (dw) obj.w = Math.max(min, obj.w + dw);
    if (dh) obj.h = Math.max(min, obj.h + dh);
    changed = true;
  }
  if (changed) commit();
  return changed;
}

export function applyStickyColor(color) {
  const stickies = selectedObjects().filter((obj) => obj.type === 'sticky' && !obj.locked);
  for (const obj of stickies) obj.fill = color;
  if (stickies.length) commit();
}
