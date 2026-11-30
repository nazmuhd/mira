/* Undo / redo. Snapshots are JSON strings; the stack is bounded by both entry
   count and total size so boards with large embedded images cannot eat all the
   memory in the tab. */

import { state, syncIdCounters } from './state.js';
import { emit } from './lib.js';

const MAX_ENTRIES = 80;
const MAX_CHARS = 6_000_000;

let stack = [];
let index = -1;

function serialize() {
  return JSON.stringify({ objects: state.objects, connectors: state.connectors, groups: state.groups });
}

function trim() {
  while (stack.length > MAX_ENTRIES) {
    stack.shift();
    index -= 1;
  }
  let chars = 0;
  for (const entry of stack) chars += entry.length;
  while (chars > MAX_CHARS && stack.length > 1) {
    chars -= stack[0].length;
    stack.shift();
    index -= 1;
  }
}

export function initHistory(previousSnapshot = null) {
  const current = serialize();
  stack = previousSnapshot ? [previousSnapshot, current] : [current];
  index = stack.length - 1;
  emit('history');
}

export function commit() {
  const snap = serialize();
  if (index >= 0 && stack[index] === snap) return false;
  stack = stack.slice(0, index + 1);
  stack.push(snap);
  index = stack.length - 1;
  trim();
  refreshRevision();
  emit('history');
  emit('change');
  return true;
}

export function canUndo() {
  return index > 0;
}

export function canRedo() {
  return index >= 0 && index < stack.length - 1;
}

export function undo() {
  if (!canUndo()) return false;
  index -= 1;
  restore(stack[index]);
  emit('history');
  emit('change');
  emit('selection');
  return true;
}

export function redo() {
  if (!canRedo()) return false;
  index += 1;
  restore(stack[index]);
  emit('history');
  emit('change');
  emit('selection');
  return true;
}

function restore(snap) {
  const data = JSON.parse(snap);
  state.objects = data.objects || [];
  state.connectors = data.connectors || [];
  state.groups = data.groups || [];
  state.editingId = null;
  state.hover = null;
  state.groupScope = null;
  state.guides = [];
  state.marquee = null;

  const ids = new Set();
  for (const obj of state.objects) ids.add(obj.id);
  for (const conn of state.connectors) ids.add(conn.id);
  for (const group of state.groups) ids.add(group.id);
  for (const id of [...state.selection]) {
    if (!ids.has(id)) state.selection.delete(id);
  }

  syncIdCounters();
  refreshRevision();
}

function refreshRevision() {
  state.revision += 1;
}
