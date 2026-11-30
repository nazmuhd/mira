/* Layers panel: tree of groups and objects with selection, visibility and lock. */

import { state, getObject, setSelection, expandedLeafIds } from './state.js';
import { findGroup, groupLeaves } from './groups.js';
import { activatePanel, deactivatePanel, registerPanel } from './ui/panels.js';
import { commit } from './history.js';
import { zoomToSelection } from './camera.js';
import { on, emit, ic, hydrateIcons, escapeHtml } from './lib.js';

let panel = null;
let list = null;
const expanded = new Set();
const knownRoots = new Set();

const TYPE_ICON = {
  sticky: 'sticky-note',
  text: 'type',
  shape: 'shapes',
  frame: 'scan',
  image: 'image',
  stroke: 'pen-tool',
  line: 'minus',
  group: 'layers',
  comment: 'comment',
  sticker: 'sticker',
  embed: 'embed',
  table: 'grid-3x3',
  poll: 'vote',
  kanban: 'layout-template',
  card: 'sticky-note',
  mindmap: 'share-2',
  file: 'file-json',
};
const TYPE_LABEL = {
  sticky: 'Sticky note',
  text: 'Text',
  shape: 'Shape',
  frame: 'Frame',
  image: 'Image',
  stroke: 'Drawing',
  line: 'Line',
  group: 'Group',
  comment: 'Comment',
  sticker: 'Sticker',
  embed: 'Embed',
  table: 'Table',
  poll: 'Poll',
  kanban: 'Kanban',
  card: 'Card',
  mindmap: 'Mind map',
  file: 'File',
};

export function initLayers() {
  const button = document.getElementById('layersBtn');
  if (!button) return;

  panel = document.createElement('aside');
  panel.className = 'layers-panel';
  panel.hidden = true;
  panel.innerHTML = `
    <div class="layers-head">
      <span>Layers</span>
      <button class="icon-btn" data-layers-close aria-label="Close layers">${ic('x', 16)}</button>
    </div>
    <div class="layers-list"></div>`;
  document.getElementById('app').appendChild(panel);
  list = panel.querySelector('.layers-list');

  const closeLayers = () => {
    panel.hidden = true;
    button.classList.remove('is-active');
    document.getElementById('app').classList.remove('layers-open');
    deactivatePanel('layers');
  };
  registerPanel('layers', closeLayers);

  button.addEventListener('click', () => {
    if (!panel.hidden) {
      closeLayers();
      return;
    }
    activatePanel('layers');
    panel.hidden = false;
    button.classList.add('is-active');
    document.getElementById('app').classList.add('layers-open');
    render();
  });
  panel.querySelector('[data-layers-close]')?.addEventListener('click', closeLayers);

  list.addEventListener('click', (event) => {
    const action = event.target.closest('[data-layer-action]');
    if (action) {
      event.stopPropagation();
      handleAction(action.dataset.layerAction, action.dataset.layerId);
      return;
    }
    const caret = event.target.closest('[data-layer-toggle]');
    if (caret) {
      event.stopPropagation();
      const id = caret.dataset.layerToggle;
      if (expanded.has(id)) expanded.delete(id);
      else expanded.add(id);
      render();
      return;
    }
    const row = event.target.closest('[data-layer-id]');
    if (!row) return;
    const id = row.dataset.layerId;
    const group = findGroup(id);
    if (group) {
      state.groupScope = group.parentId || null;
      setSelection([id]);
    } else {
      const obj = getObject(id);
      if (obj?.groupId) state.groupScope = obj.groupId;
      setSelection([id]);
    }
    render();
  });

  list.addEventListener('dblclick', (event) => {
    const row = event.target.closest('[data-layer-id]');
    if (!row) return;
    const id = row.dataset.layerId;
    const group = findGroup(id);
    const leaves = group ? groupLeaves(id) : [id];
    if (!leaves.length) return;
    if (group) {
      state.groupScope = group.parentId || null;
      setSelection([id]);
    } else {
      setSelection([id]);
    }
    zoomToSelection({ animate: true });
  });

  on('change', () => {
    if (panel && !panel.hidden) render();
  });
  on('selection', () => {
    if (panel && !panel.hidden) render();
  });
}

function fullHidden(ids, hidden) {
  for (const id of ids) {
    const obj = getObject(id);
    if (obj) obj.hidden = hidden;
  }
}

function fullLocked(ids, locked) {
  for (const id of ids) {
    const obj = getObject(id);
    if (obj) obj.locked = locked;
  }
}

function handleAction(action, id) {
  if (action === 'hide' || action === 'show') {
    const group = findGroup(id);
    const hidden = action === 'hide';
    if (group) {
      group.hidden = hidden;
      fullHidden(groupLeaves(id), hidden);
    } else {
      const obj = getObject(id);
      if (obj) obj.hidden = hidden;
    }
    if (hidden) {
      // Clear selection that is no longer visible.
      for (const selectedId of [...state.selection]) {
        const leafIds = expandedLeafIds([selectedId]);
        const allHidden = [...leafIds].every((leafId) => getObject(leafId)?.hidden);
        if (allHidden) state.selection.delete(selectedId);
      }
      emit('selection');
    }
    commit();
    render();
    return;
  }
  if (action === 'lock' || action === 'unlock') {
    const group = findGroup(id);
    const locked = action === 'lock';
    if (group) {
      group.locked = locked;
      fullLocked(groupLeaves(id), locked);
    } else {
      const obj = getObject(id);
      if (obj) obj.locked = locked;
    }
    commit();
    render();
  }
}

function render() {
  if (!list) return;
  const rows = [];
  const roots = state.groups.filter((group) => !group.parentId);
  const loose = state.objects.filter((obj) => !obj.groupId).reverse();

  for (const group of roots) {
    if (!knownRoots.has(group.id)) {
      knownRoots.add(group.id);
      expanded.add(group.id);
    }
    renderGroup(group, 0, rows);
  }
  for (const obj of loose) {
    renderLeaf(obj, 0, rows);
  }

  list.innerHTML = rows.length
    ? rows.join('')
    : '<div class="layer-empty">Everything on the board will appear here.</div>';
  hydrateIcons(list);
}

function renderGroup(group, depth, rows) {
  const childGroups = state.groups.filter((g) => g.parentId === group.id);
  const childLeaves = group.childIds.filter((id) => getObject(id));
  const canExpand = childGroups.length > 0 || childLeaves.length > 0;
  const isOpen = expanded.has(group.id);
  const leaves = groupLeaves(group.id);
  const hidden = leaves.length > 0 && leaves.every((id) => getObject(id)?.hidden);
  const locked = leaves.length > 0 && leaves.every((id) => getObject(id)?.locked);
  rows.push(`
    <div class="layer-row${state.selection.has(group.id) ? ' is-selected' : ''}${hidden ? ' is-hidden' : ''}" data-layer-id="${group.id}" style="padding-left:${6 + depth * 14}px">
      <button class="layer-caret" data-layer-toggle="${group.id}" aria-label="${isOpen ? 'Collapse' : 'Expand'}">
        ${canExpand ? ic(isOpen ? 'chevron-down' : 'chevron-right', 13) : ''}
      </button>
      <span class="layer-icon">${ic('layers', 14)}</span>
      <button class="layer-name" title="${escapeHtml(group.name)}">${escapeHtml(group.name)}</button>
      <button class="layer-act${hidden ? ' is-on' : ''}" data-layer-action="${hidden ? 'show' : 'hide'}" data-layer-id="${group.id}" aria-label="${hidden ? 'Show' : 'Hide'}">
        ${ic(hidden ? 'eye-off' : 'eye', 14)}
      </button>
      <button class="layer-act${locked ? ' is-on' : ''}" data-layer-action="${locked ? 'unlock' : 'lock'}" data-layer-id="${group.id}" aria-label="${locked ? 'Unlock' : 'Lock'}">
        ${ic(locked ? 'lock' : 'unlock', 14)}
      </button>
    </div>`);
  if (!isOpen) return;
  for (const childGroup of childGroups) renderGroup(childGroup, depth + 1, rows);
  for (const id of childLeaves) {
    const obj = getObject(id);
    if (obj) renderLeaf(obj, depth + 1, rows);
  }
}

function renderLeaf(obj, depth, rows) {
  const hidden = obj.hidden;
  const locked = obj.locked;
  const name =
    obj.type === 'frame'
      ? obj.name
      : obj.type === 'sticky' || obj.type === 'text' || obj.type === 'shape'
        ? obj.text || TYPE_LABEL[obj.type]
        : obj.type === 'image'
          ? obj.name || 'Image'
          : obj.type === 'comment'
            ? obj.text || 'Comment'
            : obj.type === 'sticker'
              ? `${obj.emoji || '⭐'} Sticker`
              : obj.type === 'embed'
                ? obj.title || 'Embed'
                : obj.type === 'table'
                  ? `${obj.rows || 0}×${obj.cols || 0} table`
                  : obj.type === 'poll'
                    ? obj.question || 'Poll'
                    : obj.type === 'kanban'
                      ? `${obj.columns?.length || 0} columns`
                      : obj.type === 'card'
                        ? obj.title || 'Card'
                        : obj.type === 'mindmap'
                          ? obj.title || 'Mind map'
                          : obj.type === 'file'
                            ? obj.name || 'File'
                            : TYPE_LABEL[obj.type] || obj.type;
  rows.push(`
    <div class="layer-row${state.selection.has(obj.id) ? ' is-selected' : ''}${hidden ? ' is-hidden' : ''}" data-layer-id="${obj.id}" style="padding-left:${6 + depth * 14}px">
      <span class="layer-caret"></span>
      <span class="layer-icon">${ic(TYPE_ICON[obj.type] || 'square', 14)}</span>
      <button class="layer-name" title="${escapeHtml(name)}">${escapeHtml(name)}</button>
      <button class="layer-act${hidden ? ' is-on' : ''}" data-layer-action="${hidden ? 'show' : 'hide'}" data-layer-id="${obj.id}" aria-label="${hidden ? 'Show' : 'Hide'}">
        ${ic(hidden ? 'eye-off' : 'eye', 14)}
      </button>
      <button class="layer-act${locked ? ' is-on' : ''}" data-layer-action="${locked ? 'unlock' : 'lock'}" data-layer-id="${obj.id}" aria-label="${locked ? 'Unlock' : 'Lock'}">
        ${ic(locked ? 'lock' : 'unlock', 14)}
      </button>
    </div>`);
}





