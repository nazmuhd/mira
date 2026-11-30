/* Page chrome: top bar, board menu, export menu, zoom controls, help and share
   dialogs, hint pill and the empty-board hint. */

import { state, setSelection } from '../state.js';
import {
  on,
  emit,
  hydrateIcons,
  ic,
  MOD_KEY,
  escapeHtml,
} from '../lib.js';
import {
  zoomAt,
  zoomToPercent,
  fitToContent,
  zoomToSelection,
  getViewportSize,
  screenToWorld,
} from '../camera.js';
import { canUndo, canRedo, undo, redo, commit } from '../history.js';
import { saveNow, saveSoon } from '../persist.js';
import { toolHint, setTool } from '../toolbar.js';
import { createSticky, addObject } from '../board.js';
import { startEditing } from '../editing.js';
import {
  openModal,
  openMenuFor,
  confirmDialog,
  closeModal,
} from './menus.js';
import { toast } from './toast.js';
import {
  exportPNG,
  exportJSON,
  copyBoardJSON,
  triggerJSONImport,
  exportFramePNG,
  exportSVG,
  exportPDF,
  exportPPTX,
  saveBoardToFile,
  openBoardFromFile,
  exportEncryptedJSON,
  triggerEncryptedImport,
  triggerDocumentImport,
} from '../io.js';
import { openFramePanel } from '../present.js';
import { openSearch } from './search.js';
import { openTemplateGallery } from '../templates.js';
import { toggleTimer, openEmbedDialog } from '../extras.js';
import { addTableAtCenter, addPollAtCenter, addKanbanAtCenter, addCardAtCenter, addMindmapAtCenter } from '../widgets.js';
import { openObjectList } from './object-list.js';
import { initTooltips } from './tooltip.js';
import { ensureVectorRenderer, markContentDirty } from '../render.js';
import { triggerFilePicker } from '../files.js';
import { saveCurrentAsTemplate } from '../user-templates.js';
import { createBoard, openBoardDashboard, openVersionHistory } from '../boards.js';

let emptyVeil = null;

export function initChrome() {
  hydrateIcons(document);

  const title = document.getElementById('boardTitle');
  const star = document.getElementById('starBtn');
  const logo = document.getElementById('logoBtn');
  const boardMenuBtn = document.getElementById('boardMenuBtn');
  const exportBtn = document.getElementById('exportBtn');
  const presentBtn = document.getElementById('presentBtn');
  const shareBtn = document.getElementById('shareBtn');
  const searchBtn = document.getElementById('searchBtn');
  const helpBtn = document.getElementById('helpBtn');

  initTooltips();
  syncTitle();
  syncStar();
  applyTheme(state.settings.theme, { initial: true });

  title?.addEventListener('focus', () => {
    title.dataset.previous = state.board.name;
  });
  title?.addEventListener('input', () => {
    state.board.name = title.value.trim() || 'Untitled board';
    document.title = `${state.board.name} - Miro`;
    saveSoon();
  });
  title?.addEventListener('blur', () => {
    if (!title.value.trim()) title.value = 'Untitled board';
    state.board.name = title.value.trim() || 'Untitled board';
    title.value = state.board.name;
    document.title = `${state.board.name} - Miro`;
    saveSoon();
  });
  title?.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Enter') {
      event.preventDefault();
      title.blur();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      const previous = title.dataset.previous || state.board.name;
      title.value = previous;
      state.board.name = previous;
      title.blur();
    }
  });

  document.getElementById('themeBtn')?.addEventListener('click', () => {
    applyTheme(state.settings.theme === 'dark' ? 'light' : 'dark');
  });

  star?.addEventListener('click', () => {
    state.board.starred = !state.board.starred;
    syncStar();
    saveSoon();
  });

  logo?.addEventListener('click', () => openLogoMenu(logo));
  boardMenuBtn?.addEventListener('click', () => openBoardMenu(boardMenuBtn));
  exportBtn?.addEventListener('click', () => openExportMenu(exportBtn));
  presentBtn?.addEventListener('click', () => openFramePanel());
  shareBtn?.addEventListener('click', () => openShareDialog());
  searchBtn?.addEventListener('click', () => openSearch());
  document.getElementById('templatesBtn')?.addEventListener('click', () => openTemplateGallery());
  helpBtn?.addEventListener('click', () => openHelpDialog());

  document.getElementById('undoBtn')?.addEventListener('click', () => undo());
  document.getElementById('redoBtn')?.addEventListener('click', () => redo());
  document.getElementById('zoomInBtn')?.addEventListener('click', () => zoomStep(1.2));
  document.getElementById('zoomOutBtn')?.addEventListener('click', () => zoomStep(1 / 1.2));
  document.getElementById('zoomLabelBtn')?.addEventListener('click', (event) =>
    openZoomMenu(event.currentTarget),
  );
  document.getElementById('fitBtn')?.addEventListener('click', () => fitToContent({ animate: true }));

  emptyVeil = document.createElement('div');
  emptyVeil.className = 'empty-veil';
  emptyVeil.innerHTML = `
    <div class="empty-veil-inner">
      <div class="empty-veil-title">A blank canvas for your ideas</div>
      <div class="empty-veil-card" role="button" tabindex="0" aria-label="Add a sticky note">
        <kbd>Double-click</kbd> anywhere to add a sticky note
      </div>
      <div class="empty-veil-hint">S for a note  -  T for text  -  P to draw</div>
    </div>`;
  document.getElementById('app').appendChild(emptyVeil);

  const hintCard = emptyVeil.querySelector('.empty-veil-card');
  const addHintSticky = (event) => {
    event.preventDefault();
    event.stopPropagation();
    const { w, h } = getViewportSize();
    const point = screenToWorld(w / 2, h / 2);
    setTool('select');
    const sticky = createSticky(point.x, point.y);
    addObject(sticky);
    setSelection([sticky.id]);
    commit();
    startEditing(sticky.id);
  };
  hintCard?.addEventListener('click', addHintSticky);
  hintCard?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      addHintSticky(event);
    }
  });

  on('history', syncHistory);
  on('view', syncZoom);
  on('tool', syncHint);
  on('change', () => {
    syncTitle();
    syncStar();
    syncEmptyState();
    document.documentElement.dataset.theme = state.settings.theme === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.contrast = state.settings.contrast ? 'high' : 'normal';
  });
  on('editing', syncEmptyState);

  syncHistory();
  syncZoom();
  syncHint();
  syncEmptyState();
}

/* -------------------------------------------------------------------------- */
/* Top bar                                                                    */
/* -------------------------------------------------------------------------- */

function syncTitle() {
  document.title = `${state.board.name || 'Untitled board'} - Miro`;
  const title = document.getElementById('boardTitle');
  if (title && document.activeElement !== title) title.value = state.board.name || 'Untitled board';
}

function syncStar() {
  const star = document.getElementById('starBtn');
  if (!star) return;
  star.classList.toggle('is-on', state.board.starred);
  star.setAttribute('aria-pressed', String(state.board.starred));
}

function syncEmptyState() {
  if (!emptyVeil) return;
  emptyVeil.hidden = state.objects.length > 0 || Boolean(state.editingId);
}

function openLogoMenu(anchor) {
  openMenuFor(
    anchor,
    [
      { label: 'My boards', icon: 'grid-3x3', action: openBoardDashboard },
      { label: 'New board', icon: 'plus-circle', action: createNewBoard },
      { label: 'Templates', icon: 'layout-template', action: openTemplateGallery },
      { label: 'Save as template…', icon: 'copy', action: openSaveTemplateDialog },
      { separator: true },
      { label: 'Board appearance', icon: 'palette', action: openAppearanceDialog },
      { label: 'Keyboard shortcuts', icon: 'keyboard', action: () => openHelpDialog() },
      { label: 'About this board', icon: 'info', action: openAboutDialog },
    ],
    { align: 'start' },
  );
}

function openBoardMenu(anchor) {
  openMenuFor(
    anchor,
    [
      { label: 'Rename board', icon: 'pencil', action: focusTitle },
      { label: 'Version history', icon: 'timer', action: openVersionHistory },
      { label: 'Board appearance', icon: 'palette', action: openAppearanceDialog },
      { label: 'Objects list (accessibility)', icon: 'layers', action: openObjectList },
      { separator: true },
      {
        label: 'Insert',
        icon: 'plus-circle',
        children: [
          { label: 'Table', icon: 'grid-3x3', action: () => addTableAtCenter() },
          { label: 'Poll', icon: 'vote', action: () => addPollAtCenter() },
          { label: 'Kanban board', icon: 'layout-template', action: () => addKanbanAtCenter() },
          { label: 'Card', icon: 'sticky-note', action: () => addCardAtCenter() },
          { label: 'Mind map', icon: 'share-2', action: () => addMindmapAtCenter() },
          { label: 'Embed', icon: 'embed', action: openEmbedDialog },
          { label: 'Timer', icon: 'timer', action: toggleTimer },
          { label: 'File attachment', icon: 'file-json', action: () => triggerFilePicker() },
          { separator: true },
          { label: 'PDF / PowerPoint…', icon: 'upload', action: () => triggerDocumentImport() },
        ],
      },
      {
        label: 'Import',
        icon: 'upload',
        children: [
          { label: 'Board file (.json)…', icon: 'file-json', action: () => triggerJSONImport() },
          { label: 'Open board file…', icon: 'folder-open', action: () => openBoardFromFile() },
          { label: 'Encrypted board…', icon: 'unlock', action: () => triggerEncryptedImport() },
          { separator: true },
          { label: 'PDF / PowerPoint…', icon: 'file-json', action: () => triggerDocumentImport() },
        ],
      },
      {
        label: 'Export',
        icon: 'download',
        children: [
          { label: 'Image with options…', icon: 'image', action: () => openImageExportDialog() },
          { label: 'PNG', icon: 'file-image', action: () => exportPNG() },
          {
            label: 'Selection as PNG',
            icon: 'file-image',
            disabled: state.selection.size === 0,
            action: () => exportPNG({ selectionOnly: true }),
          },
          { label: 'JPG', icon: 'file-image', action: () => exportPNG({ format: 'jpeg' }) },
          { label: 'Transparent PNG', icon: 'file-image', action: () => exportPNG({ transparent: true }) },
          { label: 'SVG', icon: 'file-image', action: () => exportSVG() },
          { label: 'PDF', icon: 'file-json', action: () => exportPDF() },
          { label: 'All frames as PDF', icon: 'play', action: () => exportPDF({ allFrames: true }) },
          { label: 'Frames as PPTX', icon: 'file-json', action: () => exportPPTX({ allFrames: true }) },
          { label: 'Board as PPTX', icon: 'file-json', action: () => exportPPTX({ allFrames: false }) },
          { separator: true },
          { label: 'Board file (.json)', icon: 'file-json', action: () => exportJSON() },
          { label: 'Encrypted board', icon: 'lock', action: () => exportEncryptedJSON() },
          { label: 'Copy board data', icon: 'clipboard-copy', action: copyBoardJSON },
          { label: 'Save to file…', icon: 'download', action: () => saveBoardToFile() },
        ],
      },
      { label: 'Frames & present', icon: 'play', action: openFramePanel },
    ],
    { align: 'start' },
  );
}

function openExportMenu(anchor) {
  openMenuFor(
    anchor,
    [
      {
        label: 'Image',
        icon: 'image',
        children: [
          { label: 'Image with options…', icon: 'image', action: () => openImageExportDialog() },
          { label: 'PNG', icon: 'file-image', action: () => exportPNG() },
          {
            label: 'Selection as PNG',
            icon: 'file-image',
            disabled: state.selection.size === 0,
            action: () => exportPNG({ selectionOnly: true }),
          },
          { label: 'JPG', icon: 'file-image', action: () => exportPNG({ format: 'jpeg' }) },
          { label: 'Transparent PNG', icon: 'file-image', action: () => exportPNG({ transparent: true }) },
          { label: 'SVG', icon: 'file-image', action: () => exportSVG() },
        ],
      },
      {
        label: 'Documents',
        icon: 'file-json',
        children: [
          { label: 'PDF', icon: 'file-json', action: () => exportPDF() },
          { label: 'All frames as PDF', icon: 'play', action: () => exportPDF({ allFrames: true }) },
          { label: 'Frames as PPTX', icon: 'file-json', action: () => exportPPTX({ allFrames: true }) },
          { label: 'Board as PPTX', icon: 'file-json', action: () => exportPPTX({ allFrames: false }) },
        ],
      },
      {
        label: 'Board data',
        icon: 'file-json',
        children: [
          { label: 'Board file (.json)', icon: 'file-json', action: () => exportJSON() },
          { label: 'Encrypted board…', icon: 'lock', action: () => exportEncryptedJSON() },
          { label: 'Copy board data', icon: 'clipboard-copy', action: copyBoardJSON },
          { separator: true },
          { label: 'Import board file…', icon: 'upload', action: () => triggerJSONImport() },
        ],
      },
    ],
    { align: 'end' },
  );
}
function openImageExportDialog() {
  const hasSelection = state.selection.size > 0;
  let scope = hasSelection ? 'selection' : 'board';
  let format = 'png';
  let transparent = false;
  let scale = 2;
  let padding = 48;

  const option = (group, value, label, active) =>
    `<button class="appearance-opt${active ? ' is-active' : ''}" data-${group}="${value}">${label}</button>`;

  openModal({
    title: 'Export image',
    subtitle: 'Choose content, format, scale and padding. Exports stay on this device.',
    body: `
      <div class="appearance-section">
        <div class="appearance-label">Content</div>
        <div class="appearance-row">
          ${option('scope', 'board', 'Whole board', scope === 'board')}
          ${option('scope', 'selection', 'Selection', scope === 'selection')}
        </div>
        ${hasSelection ? '' : '<div class="appearance-label" style="margin-top:6px">Select something to enable selection export.</div>'}
      </div>
      <div class="appearance-section">
        <div class="appearance-label">Format</div>
        <div class="appearance-row">
          ${option('format', 'png', 'PNG', true)}
          ${option('format', 'jpeg', 'JPG', false)}
        </div>
        <label class="appearance-check" data-transparent-wrap>
          <input type="checkbox" data-transparent>
          <span>Transparent background</span>
        </label>
      </div>
      <div class="appearance-section">
        <div class="appearance-label">Scale</div>
        <div class="appearance-row">
          ${option('scale', '1', '1×', false)}
          ${option('scale', '2', '2×', true)}
          ${option('scale', '3', '3×', false)}
        </div>
      </div>
      <div class="appearance-section">
        <div class="appearance-label">Padding</div>
        <div class="appearance-row">
          ${option('padding', '0', 'None', false)}
          ${option('padding', '16', '16 px', false)}
          ${option('padding', '48', '48 px', true)}
          ${option('padding', '96', '96 px', false)}
        </div>
      </div>`,
    footer: `
      <button class="btn btn-secondary" data-cancel>Cancel</button>
      <button class="btn btn-primary" data-export-go>Export image</button>`,
    onMount: (root) => {
      const bind = (group, handler) => {
        root.querySelectorAll(`[data-${group}]`).forEach((button) => {
          button.addEventListener('click', () => {
            root.querySelectorAll(`[data-${group}]`).forEach((item) => {
              item.classList.toggle('is-active', item === button);
            });
            handler(button.dataset[group]);
          });
        });
      };
      const transparentInput = root.querySelector('[data-transparent]');
      const transparentWrap = root.querySelector('[data-transparent-wrap]');
      const syncTransparent = () => {
        if (transparentWrap) transparentWrap.style.display = format === 'png' ? '' : 'none';
        if (format !== 'png' && transparentInput) transparentInput.checked = false;
        transparent = Boolean(transparentInput?.checked);
      };
      bind('scope', (value) => {
        scope = value;
      });
      bind('format', (value) => {
        format = value;
        syncTransparent();
      });
      bind('scale', (value) => {
        scale = Number(value);
      });
      bind('padding', (value) => {
        padding = Number(value);
      });
      transparentInput?.addEventListener('change', () => {
        transparent = Boolean(transparentInput.checked);
      });
      syncTransparent();
      root.querySelector('[data-cancel]')?.addEventListener('click', closeModal);
      root.querySelector('[data-export-go]')?.addEventListener('click', () => {
        closeModal();
        exportPNG({
          selectionOnly: scope === 'selection',
          format,
          transparent: format === 'png' && transparent,
          padding,
          maxScale: scale,
        });
      });
    },
  });
}

function openSaveTemplateDialog() {
  openModal({
    title: 'Save as template',
    subtitle: 'The current board becomes a reusable local template. Images and widgets are included.',
    body: `<label class="embed-field">Template name
        <input class="search-field" data-template-name value="${escapeHtml(state.board.name)}" maxlength="80" autofocus>
      </label>`,
    footer: `
      <button class="btn btn-secondary" data-cancel>Cancel</button>
      <button class="btn btn-primary" data-save-template>Save template</button>`,
    onMount: (root) => {
      const input = root.querySelector('[data-template-name]');
      const save = () => {
        if (saveCurrentAsTemplate(input.value)) closeModal();
      };
      root.querySelector('[data-cancel]')?.addEventListener('click', closeModal);
      root.querySelector('[data-save-template]')?.addEventListener('click', save);
      input?.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          save();
        }
      });
      requestAnimationFrame(() => {
        input?.focus();
        input?.select();
      });
    },
  });
}

function focusTitle() {
  const title = document.getElementById('boardTitle');
  if (!title) return;
  title.focus();
  title.select();
}

async function createNewBoard() {
  if (state.objects.length || state.connectors.length) {
    const ok = await confirmDialog({
      title: 'Start a new board?',
      message: 'Your current board stays in My boards. A blank board will open.',
      confirmLabel: 'New board',
    });
    if (!ok) return;
  }
  const ok = await createBoard();
  if (ok) {
    emit('view');
    toast('New board created', { type: 'success' });
  }
}

/* -------------------------------------------------------------------------- */
/* Zoom                                                                       */
/* -------------------------------------------------------------------------- */

function zoomStep(factor) {
  zoomAt(window.innerWidth / 2, window.innerHeight / 2, factor, { animate: true });
}

function openZoomMenu(anchor) {
  openMenuFor(
    anchor,
    [
      { label: 'Zoom in', icon: 'plus', shortcut: `${MOD_KEY} +`, action: () => zoomStep(1.2) },
      { label: 'Zoom out', icon: 'minus', shortcut: `${MOD_KEY} -`, action: () => zoomStep(1 / 1.2) },
      { label: 'Zoom to 100%', icon: 'refresh', shortcut: `${MOD_KEY} 0`, action: () => zoomToPercent(100) },
      { label: 'Zoom to fit', icon: 'maximize-2', shortcut: 'Shift 1', action: () => fitToContent({ animate: true }) },
      {
        label: 'Zoom to selection',
        icon: 'mouse-pointer-2',
        disabled: state.selection.size === 0,
        action: () => zoomToSelection({ animate: true }),
      },
      { separator: true },
      {
        label: 'Show grid',
        icon: state.settings.grid ? 'check' : 'grid-3x3',
        action: () => {
          state.settings.grid = !state.settings.grid;
          emit('view');
          saveSoon();
        },
      },
      {
        label: 'Smart guides',
        icon: state.settings.snap ? 'check' : 'grid-3x3',
        action: () => {
          state.settings.snap = !state.settings.snap;
          saveSoon();
        },
      },
    ],
    { align: 'center', side: 'top' },
  );
}

function syncZoom() {
  const label = document.getElementById('zoomLabelBtn');
  if (!label) return;
  label.textContent = `${Math.round(state.camera.zoom * 100)}%`;
}

function syncHistory() {
  const undoBtn = document.getElementById('undoBtn');
  const redoBtn = document.getElementById('redoBtn');
  if (undoBtn) undoBtn.disabled = !canUndo();
  if (redoBtn) redoBtn.disabled = !canRedo();
}

function syncHint() {
  const hint = document.getElementById('hintText');
  if (hint) hint.textContent = toolHint(state.tool);
}

/* -------------------------------------------------------------------------- */
/* Dialogs                                                                    */
/* -------------------------------------------------------------------------- */

function key(value) {
  return `<kbd class="key">${value}</kbd>`;
}

function shortcutRow(label, keys) {
  return `<div class="shortcut-row"><span>${label}</span><span class="shortcut-keys">${keys
    .map(key)
    .join('')}</span></div>`;
}

export function openHelpDialog() {
  const mod = MOD_KEY;
  const body = `
    <div class="shortcut-grid">
      <div>
        <div class="shortcut-section">
          <h4>Tools</h4>
          ${shortcutRow('Select', ['V'])}
          ${shortcutRow('Lasso select', ['Q'])}
          ${shortcutRow('Hand / pan', ['H'])}
          ${shortcutRow('Sticky note', ['S'])}
          ${shortcutRow('Text', ['T'])}
          ${shortcutRow('Shape', ['R'])}
          ${shortcutRow('Pen', ['P'])}
          ${shortcutRow('Eraser', ['E'])}
          ${shortcutRow('Connector', ['C'])}
          ${shortcutRow('Comment', ['N'])}
          ${shortcutRow('Frame', ['F'])}
          ${shortcutRow('Add image', ['I'])}
        </div>
        <div class="shortcut-section">
          <h4>Editing</h4>
          ${shortcutRow('Undo', [mod, 'Z'])}
          ${shortcutRow('Redo', [mod, 'Shift', 'Z'])}
          ${shortcutRow('Copy / Cut / Paste', [mod, 'C / X / V'])}
          ${shortcutRow('Duplicate', [mod, 'D'])}
          ${shortcutRow('Select all', [mod, 'A'])}
          ${shortcutRow('Delete', ['Del'])}
          ${shortcutRow('Edit text', ['Enter'])}
          ${shortcutRow('Nudge selection', ['Up', 'Down', 'Left', 'Right'])}
          ${shortcutRow('Resize selection', ['Alt', 'Shift', 'Arrows'])}
          ${shortcutRow('Cycle objects', ['Tab', 'Shift+Tab'])}
          ${shortcutRow('Cycle objects', ['Alt', 'Arrows Left/Right'])}
        </div>
      </div>
      <div>
        <div class="shortcut-section">
          <h4>Canvas</h4>
          ${shortcutRow('Pan', ['Space', '+ drag'])}
          ${shortcutRow('Pan with wheel', ['Scroll'])}
          ${shortcutRow('Zoom', [mod, '+ scroll'])}
          ${shortcutRow('Zoom to 100%', [mod, '0'])}
          ${shortcutRow('Zoom to fit', ['Shift', '1'])}
          ${shortcutRow('Multi-select', ['Shift', '+ click'])}
          ${shortcutRow('Marquee select', ['Drag'])}
        </div>
        <div class="shortcut-section">
          <h4>Board</h4>
          ${shortcutRow('Save now', [mod, 'S'])}
          ${shortcutRow('Search board', [mod, 'F'])}
          ${shortcutRow('Cancel / deselect', ['Esc'])}
          ${shortcutRow('Show shortcuts', ['?'])}
          ${shortcutRow('Delete a selection', ['Del', '/', '⌫'])}
        </div>
        <div class="shortcut-foot">
          Everything runs locally in your browser. Nothing is uploaded.
        </div>
      </div>
    </div>`;

  openModal({
    title: 'Keyboard shortcuts',
    subtitle: 'A few shortcuts make the board feel a lot faster.',
    wide: true,
    body,
    footer: `<button class="btn btn-primary" data-close>Got it</button>`,
    onMount: (root) => {
      root.querySelector('[data-close]')?.addEventListener('click', closeModal);
    },
  });
}

function openShareDialog() {
  openModal({
    title: 'Share this board',
    subtitle: 'This whiteboard is offline by design — your board never leaves this device.',
    body: `
      <div class="share-hero">
        <div class="share-hero-icon">${ic('share-2', 20)}</div>
        <div>
          <div class="share-hero-title">No server, no account, no tracking</div>
          <div class="share-hero-text">Move the board between devices by exporting a board file. Images are embedded in it.</div>
        </div>
      </div>
      <div class="share-actions">
        <button class="share-action" data-share="png">
          <span class="mi">${ic('file-image', 16)}</span>
          <span><span class="share-action-label">Export as PNG</span><span class="share-action-desc" style="display:block">A flat image of everything on the board</span></span>
        </button>
        <button class="share-action" data-share="json">
          <span class="mi">${ic('file-json', 16)}</span>
          <span><span class="share-action-label">Download board file</span><span class="share-action-desc" style="display:block">Editable .json, including notes, frames and images</span></span>
        </button>
        <button class="share-action" data-share="copy">
          <span class="mi">${ic('clipboard-copy', 16)}</span>
          <span><span class="share-action-label">Copy board data</span><span class="share-action-desc" style="display:block">Put the board JSON on the clipboard</span></span>
        </button>
        <button class="share-action" data-share="import">
          <span class="mi">${ic('upload', 16)}</span>
          <span><span class="share-action-label">Import a board file</span><span class="share-action-desc" style="display:block">Replace this board with a saved .json file</span></span>
        </button>
      </div>`,
    footer: `<button class="btn btn-secondary" data-close>Done</button>`,
    onMount: (root) => {
      root.querySelectorAll('[data-share]').forEach((button) => {
        button.addEventListener('click', () => {
          const action = button.dataset.share;
          if (action === 'png') exportPNG();
          else if (action === 'json') exportJSON();
          else if (action === 'copy') copyBoardJSON();
          else if (action === 'import') {
            closeModal();
            triggerJSONImport();
          }
        });
      });
      root.querySelector('[data-close]')?.addEventListener('click', closeModal);
    },
  });
}

function openAboutDialog() {
  openModal({
    title: 'About this board',
    subtitle: 'An offline, single-user Miro-style whiteboard.',
    body: `
      <div class="modal-sub" style="margin:0 0 12px">
        Built as a frontend-only whiteboard. Boards are saved to this browser automatically.
        Images are embedded, exports are generated locally, and there is no backend of any kind.
      </div>
      <div class="share-actions">
        <button class="share-action" data-about="shortcuts">
          <span class="mi">${ic('keyboard', 16)}</span>
          <span><span class="share-action-label">Keyboard shortcuts</span><span class="share-action-desc" style="display:block">See everything you can do from the keyboard</span></span>
        </button>
        <button class="share-action" data-about="save">
          <span class="mi">${ic('file-json', 16)}</span>
          <span><span class="share-action-label">Where is my board saved?</span><span class="share-action-desc" style="display:block">In this browser's local storage. Export a file to back it up.</span></span>
        </button>
      </div>`,
    footer: `<button class="btn btn-secondary" data-close>Close</button>`,
    onMount: (root) => {
      root.querySelectorAll('[data-about]').forEach((button) => {
        button.addEventListener('click', () => {
          if (button.dataset.about === 'shortcuts') {
            closeModal();
            setTimeout(() => openHelpDialog(), 60);
          } else if (button.dataset.about === 'save') {
            saveNow();
            toast('Saved locally in this browser', { type: 'success' });
          }
        });
      });
      root.querySelector('[data-close]')?.addEventListener('click', closeModal);
    },
  });
}

/* -------------------------------------------------------------------------- */
/* Theme & appearance                                                         */
/* -------------------------------------------------------------------------- */

export function applyTheme(theme, { initial = false } = {}) {
  const next = theme === 'dark' ? 'dark' : 'light';
  state.settings.theme = next;
  document.documentElement.dataset.theme = next;
  document.documentElement.dataset.contrast = state.settings.contrast ? 'high' : 'normal';
  const lightDefault = '#f4f4f6';
  const darkDefault = '#15151c';
  if (next === 'dark') {
    if (state.board.bg === lightDefault || state.board.bg === '#ffffff') {
      state.board.bg = darkDefault;
    }
  } else if (state.board.bg === darkDefault || state.board.bg === '#0f0f14') {
    state.board.bg = lightDefault;
  }
  syncTheme();
  emit('view');
  if (!initial) saveSoon();
}

function syncTheme() {
  const dark = state.settings.theme === 'dark';
  const button = document.getElementById('themeBtn');
  if (button) {
    button.setAttribute('aria-pressed', String(dark));
    button.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
    button.setAttribute('data-tip', dark ? 'Switch to light mode' : 'Switch to dark mode');
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#15151c' : '#ffffff');
}

export function openAppearanceDialog() {
  const colors = ['#f4f4f6', '#ffffff', '#fff7e6', '#eef4ff', '#15151c', '#0f0f14', '#050038', '#1f2937'];
  const body = `
    <div class="appearance-section">
      <div class="appearance-label">Theme</div>
      <div class="appearance-row">
        <button class="appearance-opt${state.settings.theme === 'light' ? ' is-active' : ''}" data-theme="light">Light</button>
        <button class="appearance-opt${state.settings.theme === 'dark' ? ' is-active' : ''}" data-theme="dark">Dark</button>
      </div>
    </div>
    <div class="appearance-section">
      <div class="appearance-label">Background</div>
      <div class="appearance-row">
        ${['dots', 'lines', 'plain']
          .map(
            (style) => `<button class="appearance-opt${state.settings.bgStyle === style ? ' is-active' : ''}" data-bg-style="${style}">
              ${style[0].toUpperCase() + style.slice(1)}
            </button>`,
          )
          .join('')}
      </div>
      <div class="appearance-swatches">
        ${colors
          .map(
            (color) => `<button class="appearance-swatch${state.board.bg === color ? ' is-active' : ''}" data-bg-color="${color}" style="background:${color}" aria-label="${color}"></button>`,
          )
          .join('')}
      </div>
    </div>
    <div class="appearance-section">
      <label class="appearance-check">
        <input type="checkbox" data-grid-toggle ${state.settings.grid ? 'checked' : ''}>
        <span>Show grid</span>
      </label>
      <label class="appearance-check">
        <input type="checkbox" data-contrast-toggle ${state.settings.contrast ? 'checked' : ''}>
        <span>High-contrast interface</span>
      </label>
      <label class="appearance-check">
        <input type="checkbox" data-clip-frames ${state.settings.clipFrames ? 'checked' : ''}>
        <span>Clip contents to frames</span>
      </label>
      <label class="appearance-check">
        <input type="checkbox" data-vector-toggle ${state.settings.vectorRenderer ? 'checked' : ''}>
        <span>WebGL vector objects (beta)</span>
      </label>
    </div>`;

  openModal({
    title: 'Board appearance',
    subtitle: 'Theme, background style and colour. Everything stays local.',
    body,
    footer: `<button class="btn btn-primary" data-close>Done</button>`,
    onMount: (root) => {
      const bindGroup = (selector, handler) => {
        root.querySelectorAll(selector).forEach((button) => {
          button.addEventListener('click', () => {
            root.querySelectorAll(selector).forEach((b) => b.classList.toggle('is-active', b === button));
            handler(button);
          });
        });
      };
      bindGroup('[data-theme]', (button) => applyTheme(button.dataset.theme));
      bindGroup('[data-bg-style]', (button) => {
        state.settings.bgStyle = button.dataset.bgStyle;
        emit('view');
        saveSoon();
      });
      bindGroup('[data-bg-color]', (button) => {
        state.board.bg = button.dataset.bgColor;
        emit('view');
        saveSoon();
      });
      root.querySelector('[data-grid-toggle]')?.addEventListener('change', (event) => {
        state.settings.grid = event.target.checked;
        emit('view');
        saveSoon();
      });
      root.querySelector('[data-contrast-toggle]')?.addEventListener('change', (event) => {
        state.settings.contrast = event.target.checked;
        document.documentElement.dataset.contrast = state.settings.contrast ? 'high' : 'normal';
        emit('change');
        saveSoon();
      });
      root.querySelector('[data-clip-frames]')?.addEventListener('change', (event) => {
        state.settings.clipFrames = event.target.checked;
        emit('view');
        emit('change');
        saveSoon();
      });
      root.querySelector('[data-vector-toggle]')?.addEventListener('change', (event) => {
        state.settings.vectorRenderer = event.target.checked;
        if (state.settings.vectorRenderer) ensureVectorRenderer();
        markContentDirty();
        emit('view');
        saveSoon();
      });
      root.querySelector('[data-close]')?.addEventListener('click', closeModal);
    },
  });
}

/* -------------------------------------------------------------------------- */
/* Misc                                                                       */
/* -------------------------------------------------------------------------- */

export { openShareDialog, openAboutDialog };




