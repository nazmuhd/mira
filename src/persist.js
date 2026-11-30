/* Local persistence. Boards never leave the device: everything (including
   embedded images) is stored in localStorage under a versioned key. */

import { state } from './state.js';
import { applyBoardData, normalizeBoardData } from './board.js';
import { initHistory } from './history.js';
import { emit, clamp, debounce, on } from './lib.js';
import { MIN_ZOOM, MAX_ZOOM } from './camera.js';
import { toast } from './ui/toast.js';

const STORAGE_KEY = 'miro-clone-board-v1';
const LEGACY_KEY = 'miro-lite-board-v2';

let quotaWarned = false;

export function boardPayload() {
  return {
    version: 1,
    name: state.board.name,
    starred: state.board.starred,
    bg: state.board.bg,
    objects: state.objects,
    connectors: state.connectors,
    groups: state.groups,
    view: { ...state.camera },
    settings: { ...state.settings },
  };
}

export function serializeBoard(pretty = false) {
  return JSON.stringify(boardPayload(), null, pretty ? 2 : 0);
}

function readJSON(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function viewFrom(raw) {
  const view = raw && raw.view;
  if (!view) return null;
  const x = Number(view.x);
  const y = Number(view.y);
  const zoom = Number(view.zoom);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(zoom)) return null;
  return { x, y, zoom: clamp(zoom, MIN_ZOOM, MAX_ZOOM) };
}

/**
 * Loads the saved board (or migrates the previous single-file version).
 * Always initialises the undo stack afterwards.
 */
export function loadBoard() {
  let raw = readJSON(STORAGE_KEY);
  let legacy = false;
  if (!raw) {
    raw = readJSON(LEGACY_KEY);
    legacy = Boolean(raw);
  }

  let hasView = false;
  if (raw) {
    const data = normalizeBoardData(raw);
    applyBoardData(data);
    const view = viewFrom(raw);
    if (view) {
      state.camera = view;
      hasView = true;
    }
    if (raw.bg && typeof raw.bg === 'string') state.board.bg = raw.bg;
    if (raw.settings && typeof raw.settings === 'object') {
      state.settings.grid = raw.settings.grid !== false;
      state.settings.snap = raw.settings.snap !== false;
      state.settings.theme = raw.settings.theme === 'dark' || raw.settings.theme === 'light'
        ? raw.settings.theme
        : state.settings.theme;
      state.settings.bgStyle = ['dots', 'lines', 'plain'].includes(raw.settings.bgStyle)
        ? raw.settings.bgStyle
        : 'dots';
      state.settings.contrast = Boolean(raw.settings.contrast);
      state.settings.clipFrames = Boolean(raw.settings.clipFrames);
      state.settings.vectorRenderer = raw.settings.vectorRenderer !== false;
    }
    if (raw.name) state.board.name = String(raw.name).slice(0, 80);
    state.board.starred = Boolean(raw.starred);
  }

  initHistory();
  if (legacy) {
    scheduleSave(0);
  }
  return { loaded: Boolean(raw), hasView, legacy };
}

export function startPersistence() {
  // Content changes autosave; camera-only changes wait for beforeunload so
  // panning and zooming never stringify the whole board.
  on('change', scheduleSave);
  window.addEventListener('beforeunload', () => saveNow());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveNow();
  });
}

const scheduleSave = debounce(() => saveNow(), 350);

export function saveSoon() {
  scheduleSave();
}

export function saveNow() {
  scheduleSave.cancel();
  try {
    localStorage.setItem(STORAGE_KEY, serializeBoard(false));
    localStorage.setItem('miro-clone-saved-at', String(Date.now()));
    quotaWarned = false;
  } catch (error) {
    if (!quotaWarned) {
      quotaWarned = true;
      toast(
        'This board is too large to auto-save. Export it as a .json file to keep your work.',
        { type: 'error', duration: 5200 },
      );
    }
    console.warn('[persist] could not save board', error);
  }
}

export function replaceBoard(data, { keepView = false, undoable = false } = {}) {
  const previous = undoable
    ? JSON.stringify({ objects: state.objects, connectors: state.connectors, groups: state.groups })
    : null;
  const normalized = normalizeBoardData(data);
  applyBoardData(normalized);
  if (data.bg) state.board.bg = data.bg;
  if (data.settings) {
    state.settings.grid = data.settings.grid !== false;
    state.settings.snap = data.settings.snap !== false;
    state.settings.theme = data.settings.theme === 'dark' || data.settings.theme === 'light'
      ? data.settings.theme
      : state.settings.theme;
    state.settings.bgStyle = ['dots', 'lines', 'plain'].includes(data.settings.bgStyle)
      ? data.settings.bgStyle
      : 'dots';
    state.settings.contrast = Boolean(data.settings.contrast);
    state.settings.clipFrames = Boolean(data.settings.clipFrames);
    state.settings.vectorRenderer = data.settings.vectorRenderer !== false;
  }
  if (!keepView) {
    const view = viewFrom(data);
    if (view) state.camera = view;
  }
  initHistory(previous);
  emit('change');
  emit('selection');
  emit('view');
  saveNow();
}

export function newBoard() {
  const previous = JSON.stringify({ objects: state.objects, connectors: state.connectors, groups: state.groups });
  applyBoardData({ name: 'Untitled board', objects: [], connectors: [], groups: [] });
  state.board.starred = false;
  state.settings.grid = true;
  state.settings.snap = true;
  initHistory(previous);
  emit('change');
  emit('selection');
  saveNow();
}

export async function readBoardFile(file) {
  const text = await file.text();
  const raw = JSON.parse(text);
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.objects)) {
    throw new Error('That file does not look like a board export.');
  }
  return raw;
}

export { STORAGE_KEY };
