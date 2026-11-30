/* Global application state. Deliberately a single mutable object: this is a
   canvas app, and sharing one board model across renderer + tools keeps the
   hot paths allocation-free. All changes are announced through the event bus
   (see lib.js) so the renderer, history and UI stay in sync. */

import { emit } from './lib.js';

export const state = {
  tool: 'select',
  objects: [],
  connectors: [],
  groups: [],

  selection: new Set(),
  hover: null, // { kind: 'object' | 'connector', id }
  hoverHandle: null, // 'nw' | 'n' | ... while hovering a resize handle

  camera: { x: 0, y: 0, zoom: 1 },

  board: {
    name: 'Untitled board',
    starred: false,
    bg: '#f4f4f6',
  },

  settings: {
    grid: true,
    snap: true,
    theme: typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    bgStyle: 'dots',
    contrast: false,
    clipFrames: false,
    vectorRenderer: true,
  },

  presets: {
    sticky: {
      fill: '#FFED75',
      textColor: '#1A1A1A',
      fontSize: 16,
      align: 'center',
    },
    shape: {
      kind: 'rect',
      fill: '#FFFFFF',
      stroke: '#1A1A1A',
      strokeWidth: 2,
      textColor: '#1A1A1A',
      fontSize: 16,
    },
    text: {
      color: '#1A1A1A',
      fontSize: 20,
      bold: false,
      italic: false,
      align: 'left',
    },
    stroke: {
      color: '#1A1A1A',
      color2: '#FF6B6B',
      width: 3,
      smart: false,
    },
    connector: {
      color: '#6B6B7B',
      width: 2,
      dashed: false,
    },
  },

  clipboard: null,
  editingId: null,
  liveStroke: null,
  inlineEditId: null,
  groupScope: null,
  pointer: { x: 0, y: 0 },
  guides: [],
  marquee: null,
  lasso: null,
  connectDraft: null,
  connectionTargetId: null,
  spaceDown: false,

  // Bumped by every committed change; lets caches know when to rebuild.
  revision: 0,
};

let objectCounter = 1;
let connectorCounter = 1;
let groupCounter = 1;

export function newObjectId() {
  return `o${objectCounter++}`;
}

export function newConnectorId() {
  return `c${connectorCounter++}`;
}

export function newGroupId() {
  return `g${groupCounter++}`;
}

/** Make sure fresh ids never collide with an imported / restored board. */
export function syncIdCounters() {
  let maxObject = 0;
  for (const obj of state.objects) {
    const n = parseInt(String(obj.id).replace(/^o/, ''), 10);
    if (Number.isFinite(n) && n > maxObject) maxObject = n;
  }
  let maxConnector = 0;
  for (const conn of state.connectors) {
    const n = parseInt(String(conn.id).replace(/^c/, ''), 10);
    if (Number.isFinite(n) && n > maxConnector) maxConnector = n;
  }
  let maxGroup = 0;
  for (const group of state.groups) {
    const n = parseInt(String(group.id).replace(/^g/, ''), 10);
    if (Number.isFinite(n) && n > maxGroup) maxGroup = n;
  }
  objectCounter = Math.max(objectCounter, maxObject + 1);
  connectorCounter = Math.max(connectorCounter, maxConnector + 1);
  groupCounter = Math.max(groupCounter, maxGroup + 1);
}

export function getObject(id) {
  for (const obj of state.objects) if (obj.id === id) return obj;
  return null;
}

export function getConnector(id) {
  for (const conn of state.connectors) if (conn.id === id) return conn;
  return null;
}

export function selectedObjects() {
  const ids = expandedLeafIds();
  return state.objects.filter((obj) => ids.has(obj.id));
}

export function expandedLeafIds(ids = state.selection) {
  const out = new Set();
  const groupMap = new Map(state.groups.map((group) => [group.id, group]));
  const visit = (id) => {
    const group = groupMap.get(id);
    if (group) {
      for (const child of group.childIds) visit(child);
      return;
    }
    out.add(id);
  };
  for (const id of ids) visit(id);
  return out;
}

export function groupMap() {
  return new Map(state.groups.map((group) => [group.id, group]));
}

export function topLevelId(id) {
  const groups = groupMap();
  let current = id;
  const seen = new Set();
  for (;;) {
    const group = groups.get(current);
    let parent = group ? group.parentId : getObject(current)?.groupId;
    if (!parent || seen.has(parent)) break;
    seen.add(parent);
    current = parent;
  }
  return current;
}

export function parentGroupOf(id) {
  const group = groupMap().get(id);
  if (group) return group.parentId || null;
  return getObject(id)?.groupId || null;
}

export function isDescendantOf(id, groupId) {
  const groups = groupMap();
  let current = id;
  const seen = new Set();
  for (;;) {
    const group = groups.get(current);
    const parent = group ? group.parentId : getObject(current)?.groupId;
    if (!parent) return false;
    if (parent === groupId) return true;
    if (seen.has(parent)) return false;
    seen.add(parent);
    current = parent;
  }
}

/** Which id a canvas click should select, taking groups and group scope into account. */
export function selectionTargetForLeaf(leafId) {
  if (state.groupScope && isDescendantOf(leafId, state.groupScope)) {
    const groups = groupMap();
    let current = leafId;
    let parent = getObject(leafId)?.groupId || null;
    while (parent && parent !== state.groupScope) {
      current = parent;
      parent = groups.get(parent)?.parentId || null;
    }
    return current;
  }
  return topLevelId(leafId);
}

export function selectedConnectors() {
  return state.connectors.filter((conn) => state.selection.has(conn.id));
}

export function hasSelection() {
  return state.selection.size > 0;
}

export function isSelected(id) {
  if (state.selection.has(id)) return true;
  const groups = groupMap();
  for (const selected of state.selection) {
    if (groups.has(selected) && isDescendantOf(id, selected)) return true;
  }
  return false;
}

export function clearSelection({ silent = false } = {}) {
  if (state.selection.size === 0) {
    if (state.groupScope) state.groupScope = null;
    return;
  }
  state.selection.clear();
  state.groupScope = null;
  if (!silent) emitSelection();
}

export function setSelection(ids, { add = false, silent = false } = {}) {
  if (!add) state.selection.clear();
  for (const id of ids) {
    if (id != null) state.selection.add(id);
  }
  if (!silent) emitSelection();
}

export function toggleSelection(id) {
  if (state.selection.has(id)) state.selection.delete(id);
  else state.selection.add(id);
  emitSelection();
}

export function emitSelection() {
  emit('selection');
}
