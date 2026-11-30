/* Group tree operations. Groups live in state.groups as
   { id, childIds: [leafId | groupId], parentId, name, locked, hidden }.
   Leaves keep `groupId` pointing at their direct parent group. */

import {
  state,
  getObject,
  selectedObjects,
  topLevelId,
  parentGroupOf,
  newGroupId,
  setSelection,
} from './state.js';
import { objectBounds, unionBounds } from './board.js';

export function findGroup(id) {
  return state.groups.find((group) => group.id === id) || null;
}

export function isGroup(id) {
  return Boolean(findGroup(id));
}

export function groupLeaves(groupId) {
  const out = [];
  const group = findGroup(groupId);
  if (!group) return out;
  const visit = (id) => {
    const childGroup = findGroup(id);
    if (childGroup) {
      for (const child of childGroup.childIds) visit(child);
      return;
    }
    const obj = getObject(id);
    if (obj) out.push(obj.id);
  };
  for (const child of group.childIds) visit(child);
  return out;
}

export function groupBounds(groupId) {
  const leaves = groupLeaves(groupId)
    .map((id) => getObject(id))
    .filter(Boolean);
  return unionBounds(leaves.map((obj) => objectBounds(obj)));
}

export function groupsForLeaves(leafIds) {
  const wanted = new Set(leafIds);
  return state.groups.filter((group) => {
    const leaves = groupLeaves(group.id);
    return leaves.length > 0 && leaves.every((id) => wanted.has(id));
  });
}

function detachFromParent(id) {
  const parentId = parentGroupOf(id);
  if (!parentId) return;
  const parent = findGroup(parentId);
  if (parent) parent.childIds = parent.childIds.filter((childId) => childId !== id);
  const group = findGroup(id);
  if (group) group.parentId = null;
  else {
    const obj = getObject(id);
    if (obj) delete obj.groupId;
  }
}

function attachToGroup(id, groupId) {
  const group = findGroup(groupId);
  if (!group) return;
  if (!group.childIds.includes(id)) group.childIds.push(id);
  const childGroup = findGroup(id);
  if (childGroup) childGroup.parentId = groupId;
  else {
    const obj = getObject(id);
    if (obj) obj.groupId = groupId;
  }
}

export function groupSelection() {
  const roots = new Set();
  for (const id of state.selection) {
    roots.add(state.groupScope ? id : topLevelId(id));
  }
  if (roots.size < 2) return null;

  const scopeGroup = state.groupScope ? findGroup(state.groupScope) : null;
  for (const id of roots) detachFromParent(id);
  cleanupEmptyGroups();

  const group = {
    id: newGroupId(),
    childIds: [...roots],
    parentId: scopeGroup && findGroup(scopeGroup.id) ? scopeGroup.id : null,
    name: 'Group',
    locked: false,
    hidden: false,
  };
  state.groups.push(group);
  if (group.parentId) {
    const parent = findGroup(group.parentId);
    if (parent) parent.childIds.push(group.id);
  }
  for (const id of roots) attachToGroup(id, group.id);
  setSelection([group.id]);
  return group;
}

export function ungroupSelection() {
  const targets = new Set();
  for (const id of state.selection) {
    if (findGroup(id)) {
      targets.add(id);
      continue;
    }
    const obj = getObject(id);
    if (obj?.groupId) targets.add(obj.groupId);
  }
  if (targets.size === 0) return false;

  const promoted = [];
  for (const groupId of [...targets]) {
    const group = findGroup(groupId);
    if (!group) continue;
    const parent = findGroup(group.parentId);
    const children = [...group.childIds];
    if (parent) {
      const index = parent.childIds.indexOf(group.id);
      if (index >= 0) parent.childIds.splice(index, 1, ...children);
      else parent.childIds.push(...children);
      for (const childId of children) {
        const childGroup = findGroup(childId);
        if (childGroup) childGroup.parentId = parent.id;
        else {
          const child = getObject(childId);
          if (child) child.groupId = parent.id;
        }
      }
    } else {
      for (const childId of children) {
        const childGroup = findGroup(childId);
        if (childGroup) childGroup.parentId = null;
        else {
          const child = getObject(childId);
          if (child) delete child.groupId;
        }
      }
    }
    state.groups = state.groups.filter((g) => g.id !== group.id);
    promoted.push(...children);
  }

  const valid = promoted.filter((id) => getObject(id) || findGroup(id));
  setSelection(valid);
  state.groupScope = null;
  cleanupEmptyGroups();
  return true;
}

export function removeFromGroups(ids) {
  const set = ids instanceof Set ? ids : new Set(ids);
  for (const id of set) {
    const group = findGroup(id);
    if (group) {
      const parent = findGroup(group.parentId);
      if (parent) parent.childIds = parent.childIds.filter((child) => child !== group.id);
      state.groups = state.groups.filter((g) => g.id !== group.id);
      continue;
    }
    const obj = getObject(id);
    if (obj?.groupId) {
      const owner = findGroup(obj.groupId);
      if (owner) owner.childIds = owner.childIds.filter((child) => child !== id);
      delete obj.groupId;
    }
  }
  cleanupEmptyGroups();
}

export function cleanupEmptyGroups() {
  let changed = true;
  while (changed) {
    changed = false;
    for (const group of [...state.groups]) {
      if (group.childIds.length === 0) {
        const parent = findGroup(group.parentId);
        if (parent) parent.childIds = parent.childIds.filter((id) => id !== group.id);
        state.groups = state.groups.filter((g) => g.id !== group.id);
        changed = true;
      }
    }
  }
  for (const group of state.groups) {
    group.childIds = group.childIds.filter((id) => getObject(id) || findGroup(id));
    group.parentId = group.parentId && findGroup(group.parentId) ? group.parentId : null;
  }
}

export function enterGroupScope(leafId) {
  const parent = getObject(leafId)?.groupId;
  if (!parent) return null;
  state.groupScope = parent;
  return parent;
}

export function exitGroupScope() {
  const hadScope = Boolean(state.groupScope);
  state.groupScope = null;
  if (hadScope) {
    const roots = new Set();
    for (const obj of selectedObjects()) roots.add(topLevelId(obj.id));
    if (roots.size) setSelection([...roots]);
  }
  return hadScope;
}

export function setSelectionLocked(locked) {
  const groups = new Set([...state.selection].filter((id) => findGroup(id)));
  for (const obj of selectedObjects()) obj.locked = locked;
  for (const group of state.groups) {
    if (groups.has(group.id)) group.locked = locked;
    // Propagate group lock changes to nested leaves even when the group was
    // selected indirectly.
    if (groups.has(group.id)) {
      for (const id of groupLeaves(group.id)) {
        const child = getObject(id);
        if (child) child.locked = locked;
      }
    }
  }
  return selectedObjects().length > 0;
}

export function setSelectionHidden(hidden) {
  const groups = new Set([...state.selection].filter((id) => findGroup(id)));
  for (const obj of selectedObjects()) obj.hidden = hidden;
  for (const group of state.groups) {
    if (groups.has(group.id)) group.hidden = hidden;
  }
  return selectedObjects().length > 0;
}

export function selectionHasGroup() {
  return [...state.selection].some((id) => findGroup(id));
}

export function selectionGroups() {
  return [...state.selection].map((id) => findGroup(id)).filter(Boolean);
}

export function selectionGroupBounds() {
  const bounds = selectionGroups().map((group) => groupBounds(group.id)).filter(Boolean);
  return unionBounds(bounds);
}

export function directGroupOfLeaf(leafId) {
  return getObject(leafId)?.groupId || null;
}

export function isLeafLocked(leafId) {
  let current = leafId;
  const seen = new Set();
  for (;;) {
    const obj = getObject(current);
    if (obj?.locked) return true;
    const groupId = obj ? obj.groupId : findGroup(current)?.parentId;
    if (!groupId || seen.has(groupId)) return false;
    seen.add(groupId);
    const group = findGroup(groupId);
    if (group?.locked) return true;
    current = groupId;
  }
}

export function isLeafHidden(leafId) {
  let current = leafId;
  const seen = new Set();
  for (;;) {
    const obj = getObject(current);
    if (obj?.hidden) return true;
    const groupId = obj ? obj.groupId : findGroup(current)?.parentId;
    if (!groupId || seen.has(groupId)) return false;
    seen.add(groupId);
    const group = findGroup(groupId);
    if (group?.hidden) return true;
    current = groupId;
  }
}

export { parentGroupOf };
