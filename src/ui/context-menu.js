/* Right-click menu for objects and empty canvas. */

import { state, setSelection, selectedObjects } from '../state.js';
import { screenToWorld, fitToContent } from '../camera.js';
import { addObject, createSticky, createText, connectorRoute, connectorLabelPoint } from '../board.js';
import { commit } from '../history.js';
import { startEditing } from '../editing.js';
import {
  copySelection,
  cutSelection,
  pasteClipboard,
  duplicateSelection,
  deleteSelectedItems,
  bringSelectionToFront,
  sendSelectionToBack,
  hasClipboard,
  selectAllObjects,
  lockSelection,
  hideSelection,
  groupSelectionAction,
  ungroupSelectionAction,
} from '../io.js';
import { openMenuAt } from './menus.js';
import { MOD_KEY } from '../lib.js';
import { selectionHasGroup } from '../groups.js';
import { openCommentThread } from '../extras.js';
import { addTableAt, addPollAt, addKanbanAt, addCardAt, addMindmapAt } from '../widgets.js';
import { triggerFilePicker } from '../files.js';

export function showContextMenu(x, y, hit) {
  const objects = selectedObjects();
  const single = objects.length === 1 ? objects[0] : null;
  const hasSelection = state.selection.size > 0;
  const items = [];

  if (hasSelection) {
    if (single && ['sticky', 'text', 'shape', 'frame'].includes(single.type)) {
      items.push({
        label: 'Edit text',
        icon: 'pencil',
        shortcut: 'Enter',
        action: () => startEditing(single.id),
      });
      items.push({ separator: true });
    }
    items.push({
      label: 'Copy',
      icon: 'copy',
      shortcut: `${MOD_KEY} C`,
      disabled: objects.length === 0,
      action: copySelection,
    });
    items.push({
      label: 'Cut',
      icon: 'scissors',
      shortcut: `${MOD_KEY} X`,
      disabled: objects.length === 0,
      action: cutSelection,
    });
    items.push({
      label: 'Paste',
      icon: 'clipboard-paste',
      shortcut: `${MOD_KEY} V`,
      disabled: !hasClipboard(),
      action: () => pasteClipboard(),
    });
    items.push({
      label: 'Duplicate',
      icon: 'copy',
      shortcut: `${MOD_KEY} D`,
      disabled: objects.length === 0,
      action: duplicateSelection,
    });
    items.push({ separator: true });
    items.push({ label: 'Bring to front', icon: 'bring-to-front', action: bringSelectionToFront });
    items.push({ label: 'Send to back', icon: 'send-to-back', action: sendSelectionToBack });
    if (single?.type === 'comment') {
      items.push({
        label: 'Open comment',
        icon: 'comment',
        action: () => openCommentThread(single),
      });
    }
    const conns = state.connectors.filter((conn) => state.selection.has(conn.id));
    if (conns.length) {
      items.push({
        label: 'Add waypoint',
        icon: 'plus',
        action: () => {
          for (const conn of conns) {
            const route = connectorRoute(conn);
            if (!route) continue;
            const point = connectorLabelPoint(route);
            if (!Array.isArray(conn.waypoints)) conn.waypoints = [];
            conn.waypoints.push({ x: point.x, y: point.y });
          }
          commit();
        },
      });
      if (conns.some((conn) => conn.waypoints?.length)) {
        items.push({
          label: 'Clear waypoints',
          icon: 'x',
          action: () => {
            for (const conn of conns) conn.waypoints = [];
            commit();
          },
        });
      }
    }
    const allLocked = objects.every((obj) => obj.locked);
    items.push({
      label: allLocked ? 'Unlock' : 'Lock',
      icon: allLocked ? 'unlock' : 'lock',
      action: () => lockSelection(!allLocked),
    });
    if (objects.length >= 2) {
      items.push({ label: 'Group', icon: 'layers', shortcut: `${MOD_KEY} G`, action: groupSelectionAction });
    }
    if (selectionHasGroup()) {
      items.push({
        label: 'Ungroup',
        icon: 'layers',
        shortcut: `${MOD_KEY} Shift G`,
        action: ungroupSelectionAction,
      });
    }
    items.push({ label: 'Hide', icon: 'layers', action: () => hideSelection(true) });
    if (objects.some((obj) => obj.rotation)) {
      items.push({
        label: 'Reset rotation',
        icon: 'refresh',
        action: () => {
          for (const obj of objects) obj.rotation = 0;
          commit();
        },
      });
    }
    items.push({ separator: true });
    items.push({
      label: 'Delete',
      icon: 'trash-2',
      shortcut: 'Del',
      danger: true,
      action: deleteSelectedItems,
    });
  } else {
    const wp = screenToWorld(x, y);
    items.push({
      label: 'Add sticky note',
      icon: 'sticky-note',
      action: () => {
        const sticky = createSticky(wp.x, wp.y);
        addObject(sticky);
        setSelection([sticky.id]);
        commit();
        startEditing(sticky.id);
      },
    });
    items.push({
      label: 'Add text',
      icon: 'type',
      action: () => {
        const text = createText(wp.x, wp.y - 10);
        addObject(text);
        setSelection([text.id]);
        startEditing(text.id);
      },
    });
    items.push({
      label: 'Add table',
      icon: 'grid-3x3',
      action: () => addTableAt(wp.x, wp.y),
    });
    items.push({
      label: 'Add poll',
      icon: 'vote',
      action: () => addPollAt(wp.x, wp.y),
    });
    items.push({
      label: 'Add Kanban',
      icon: 'layout-template',
      action: () => addKanbanAt(wp.x, wp.y),
    });
    items.push({
      label: 'Add card',
      icon: 'sticky-note',
      action: () => addCardAt(wp.x, wp.y),
    });
    items.push({
      label: 'Add mind map',
      icon: 'share-2',
      action: () => addMindmapAt(wp.x, wp.y),
    });
    items.push({
      label: 'Add file',
      icon: 'file-json',
      action: () => triggerFilePicker(wp),
    });
    items.push({ separator: true });
    items.push({
      label: 'Paste',
      icon: 'clipboard-paste',
      shortcut: `${MOD_KEY} V`,
      disabled: !hasClipboard(),
      action: () => pasteClipboard({ at: wp }),
    });
    items.push({
      label: 'Select all',
      icon: 'mouse-pointer-2',
      shortcut: `${MOD_KEY} A`,
      action: selectAllObjects,
    });
    items.push({ separator: true });
    items.push({
      label: 'Zoom to fit',
      icon: 'maximize-2',
      shortcut: 'Shift 1',
      action: () => fitToContent({ animate: true }),
    });
  }

  openMenuAt(x, y, items);
}

