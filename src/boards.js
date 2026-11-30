/* Multiple local boards + version history, stored in IndexedDB.
   The active board still mirrors to localStorage so a blocked/private-mode
   browser keeps working; the library is a graceful enhancement. */

import { state } from './state.js';
import { contentBounds } from './board.js';
import { boardPayload, replaceBoard, saveNow } from './persist.js';
import { getViewportSize } from './camera.js';
import { on, emit, debounce, escapeHtml, ic, hydrateIcons } from './lib.js';
import { openModal, closeModal, confirmDialog } from './ui/menus.js';
import { toast } from './ui/toast.js';

const DB_NAME = 'miro-clone-db';
const DB_VERSION = 1;
const CURRENT_KEY = 'miro-clone-current-board';

let dbPromise = null;
let available = false;
let currentId = null;
let lastThumbAt = 0;
let lastVersionAt = 0;
let saving = false;
let dashboardFolder = 'all';

function newId() {
  return `b_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('boards')) {
        const store = db.createObjectStore('boards', { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt');
      }
      if (!db.objectStoreNames.contains('versions')) {
        const versions = db.createObjectStore('versions', { keyPath: 'id' });
        versions.createIndex('boardId', 'boardId');
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

function put(store, value) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).put(value);
        tx.oncomplete = () => resolve(value);
        tx.onerror = () => reject(tx.error);
      }),
  );
}

function get(store, key) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readonly');
        const request = tx.objectStore(store).get(key);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
      }),
  );
}

function all(store) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readonly');
        const request = tx.objectStore(store).getAll();
        request.onsuccess = () => resolve(request.result || []);
        request.onerror = () => reject(request.error);
      }),
  );
}

function remove(store, key) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).delete(key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      }),
  );
}

function clone(value) {
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value));
  }
}

function timeAgo(timestamp) {
  const seconds = Math.max(1, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`;
  return new Date(timestamp).toLocaleDateString();
}

async function makeThumb() {
  const bounds = contentBounds();
  if (!bounds) return null;
  const padding = 36;
  const target = 360;
  const ratio = Math.max(0.04, Math.min(1, target / (bounds.w + padding * 2)));
  const { renderBoardToCanvas } = await import('./render.js');
  const canvas = renderBoardToCanvas({
    bounds,
    pixelRatio: ratio,
    padding,
    background: state.board.bg || '#f4f4f6',
  });
  return canvas.toDataURL('image/jpeg', 0.74);
}

async function flushCurrent() {
  if (!available || !currentId || saving) return;
  saving = true;
  try {
    const previous = await get('boards', currentId);
    await put('boards', {
      id: currentId,
      name: state.board.name,
      starred: state.board.starred,
      folder: previous?.folder || 'Unfiled',
      updatedAt: Date.now(),
      payload: boardPayload(),
      thumb: previous?.thumb || null,
    });
  } catch (error) {
    console.warn('[boards] save failed', error);
  } finally {
    saving = false;
  }
}

export async function saveCurrentBoard() {
  await flushCurrent();
}

export async function refreshCurrentThumb(force = false) {
  if (!available || !currentId) return;
  if (!force && Date.now() - lastThumbAt < 20000) return;
  lastThumbAt = Date.now();
  try {
    const thumb = await makeThumb();
    if (!thumb) return;
    const record = await get('boards', currentId);
    if (!record) return;
    record.thumb = thumb;
    record.updatedAt = Date.now();
    await put('boards', record);
  } catch (error) {
    console.warn('[boards] thumbnail failed', error);
  }
}

async function versionsFor(boardId) {
  const rows = await all('versions');
  return rows.filter((row) => row.boardId === boardId);
}

async function maybeSnapshot(force = false) {
  if (!available || !currentId) return;
  if (!force && Date.now() - lastVersionAt < 120000) return;
  lastVersionAt = Date.now();
  try {
    const record = await get('boards', currentId);
    if (!record) return;
    const versions = (await versionsFor(currentId)).sort((a, b) => b.createdAt - a.createdAt);
    if (versions[0] && JSON.stringify(versions[0].payload) === JSON.stringify(record.payload)) return;
    const version = {
      id: `v_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      boardId: currentId,
      createdAt: Date.now(),
      name: state.board.name,
      payload: clone(record.payload),
    };
    await put('versions', version);
    const stale = (await versionsFor(currentId))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(25);
    for (const item of stale) await remove('versions', item.id);
  } catch (error) {
    console.warn('[boards] snapshot failed', error);
  }
}

export async function initBoards() {
  try {
    await openDB();
    available = true;
  } catch (error) {
    available = false;
    console.warn('[boards] library unavailable, using single-board mode', error);
    return;
  }

  currentId = localStorage.getItem(CURRENT_KEY);
  let record = currentId ? await get('boards', currentId) : null;
  if (!record) {
    currentId = newId();
    record = {
      id: currentId,
      name: state.board.name,
      starred: state.board.starred,
      folder: 'Unfiled',
      updatedAt: Date.now(),
      payload: boardPayload(),
      thumb: null,
    };
    await put('boards', record);
    localStorage.setItem(CURRENT_KEY, currentId);
  } else {
    const lastSaved = Number(localStorage.getItem('miro-clone-saved-at') || 0);
    if (record.payload && record.updatedAt > lastSaved + 1500) {
      // The board library kept a newer copy than localStorage (for example
      // when a large board exceeded the localStorage quota).
      replaceBoard(record.payload, { keepView: false });
      saveNow();
    } else {
      record.payload = boardPayload();
      record.name = state.board.name;
      record.starred = state.board.starred;
      record.updatedAt = lastSaved || Date.now();
      await put('boards', record);
    }
    localStorage.setItem(CURRENT_KEY, currentId);
  }

  const autosave = debounce(() => {
    flushCurrent();
    maybeSnapshot();
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(() => refreshCurrentThumb(), { timeout: 4000 });
    } else {
      setTimeout(() => refreshCurrentThumb(), 600);
    }
  }, 900);
  on('change', autosave);
  window.addEventListener('beforeunload', () => {
    flushCurrent();
  });
  maybeSnapshot(true);
}

export async function listBoards() {
  if (!available) return [];
  try {
    return (await all('boards')).sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

function payloadLabel(obj) {
  if (!obj) return '';
  switch (obj.type) {
    case 'frame':
      return obj.name || 'Frame';
    case 'sticky':
    case 'text':
    case 'shape':
    case 'comment':
      return obj.text || obj.type;
    case 'image':
      return obj.name || 'Image';
    case 'embed':
      return obj.title || 'Embed';
    case 'table':
      return `${obj.rows || 0}×${obj.cols || 0} table`;
    case 'poll':
      return obj.question || 'Poll';
    case 'kanban':
      return `${obj.columns?.length || 0} column Kanban`;
    case 'card':
      return obj.title || 'Card';
    case 'mindmap':
      return obj.title || 'Mind map';
    case 'sticker':
      return `${obj.emoji || ''} Sticker`.trim();
    default:
      return obj.type || '';
  }
}

/** Full-text search across every locally stored board. */
export async function searchAllBoards(query, limit = 120) {
  if (!available) return [];
  await flushCurrent();
  const q = String(query || '').trim().toLowerCase();
  const boards = await listBoards();
  const results = [];
  for (const board of boards) {
    const payload = board.payload || {};
    for (const group of payload.groups || []) {
      const label = group.name || 'Group';
      const haystack = `${label} group`.toLowerCase();
      if (q && !haystack.includes(q)) continue;
      results.push({
        boardId: board.id,
        boardName: board.name,
        objectId: group.id,
        label,
        type: 'group',
        kind: 'group',
        updatedAt: board.updatedAt,
      });
      if (results.length >= limit) return results;
    }
    for (const obj of payload.objects || []) {
      const label = payloadLabel(obj);
      const haystack = `${label} ${obj.type || ''} ${(obj.tags || []).join(' ')}`.toLowerCase();
      if (q && !haystack.includes(q)) continue;
      results.push({
        boardId: board.id,
        boardName: board.name,
        objectId: obj.id,
        label,
        type: obj.type,
        kind: 'object',
        updatedAt: board.updatedAt,
      });
      if (results.length >= limit) return results;
    }
  }
  return results;
}

export async function openBoardById(id) {
  if (!available) return;
  if (id === currentId) {
    closeModal();
    return;
  }
  await flushCurrent();
  const record = await get('boards', id);
  if (!record) {
    toast('That board could not be found', { type: 'error' });
    return;
  }
  currentId = id;
  localStorage.setItem(CURRENT_KEY, id);
  replaceBoard(record.payload, { keepView: false });
  saveNow();
  lastThumbAt = 0;
  closeModal();
  emit('view');
  toast(`Opened “${state.board.name}”`, { type: 'success' });
}

export async function createBoard(name = 'Untitled board') {
  if (!available) {
    toast('Board library is unavailable in this browser', { type: 'error' });
    return false;
  }
  await flushCurrent();
  const { w, h } = getViewportSize();
  const payload = {
    version: 1,
    name,
    starred: false,
    bg: '#f4f4f6',
    objects: [],
    connectors: [],
    groups: [],
    view: { x: w / 2, y: h / 2, zoom: 1 },
    settings: { ...state.settings },
  };
  const record = {
    id: newId(),
    name,
    starred: false,
    folder: 'Unfiled',
    updatedAt: Date.now(),
    payload,
    thumb: null,
  };
  await put('boards', record);
  currentId = record.id;
  localStorage.setItem(CURRENT_KEY, record.id);
  replaceBoard(payload, { keepView: false });
  saveNow();
  lastThumbAt = 0;
  return true;
}

export async function renameBoardById(id, name) {
  if (!available) return;
  const clean = String(name || '').trim().slice(0, 80) || 'Untitled board';
  const record = await get('boards', id);
  if (!record) return;
  record.name = clean;
  record.updatedAt = Date.now();
  if (record.payload) record.payload.name = clean;
  await put('boards', record);
  if (id === currentId) {
    state.board.name = clean;
    const title = document.getElementById('boardTitle');
    if (title) title.value = clean;
    document.title = `${clean} - Miro`;
    emit('change');
    saveNow();
  }
}

export async function toggleBoardStar(id) {
  if (!available) return;
  const record = await get('boards', id);
  if (!record) return;
  record.starred = !record.starred;
  record.updatedAt = Date.now();
  if (record.payload) record.payload.starred = record.starred;
  await put('boards', record);
  if (id === currentId) {
    state.board.starred = record.starred;
    emit('change');
    saveNow();
  }
}

export async function setBoardFolder(id, folder) {
  if (!available) return;
  const clean = String(folder || 'Unfiled').trim().slice(0, 60) || 'Unfiled';
  const record = await get('boards', id);
  if (!record) return;
  record.folder = clean;
  record.updatedAt = Date.now();
  await put('boards', record);
  emit('change');
}

export async function duplicateBoard(id) {
  if (!available) return null;
  await flushCurrent();
  const source = await get('boards', id);
  if (!source) return null;
  const copy = {
    id: newId(),
    name: `${source.name} copy`.slice(0, 80),
    starred: false,
    folder: source.folder || 'Unfiled',
    updatedAt: Date.now(),
    payload: clone(source.payload),
    thumb: source.thumb || null,
  };
  if (copy.payload) copy.payload.name = copy.name;
  await put('boards', copy);
  return copy;
}

export async function deleteBoardById(id) {
  if (!available) return false;
  const boards = await listBoards();
  if (boards.length <= 1) {
    toast('Keep at least one board', { type: 'error' });
    return false;
  }
  await remove('boards', id);
  for (const version of await versionsFor(id)) await remove('versions', version.id);
  if (id === currentId) {
    const next = boards.find((board) => board.id !== id);
    currentId = null;
    await openBoardById(next.id);
  }
  return true;
}

/* -------------------------------------------------------------------------- */
/* UI                                                                         */
/* -------------------------------------------------------------------------- */

function boardCard(record, folders) {
  const payload = record.payload || {};
  const count = (payload.objects?.length || 0) + (payload.connectors?.length || 0);
  const active = record.id === currentId;
  const folder = record.folder || 'Unfiled';
  const thumb = record.thumb
    ? `<img src="${record.thumb}" alt="" loading="lazy">`
    : `<div class="board-thumb-empty">${ic('layout-template', 24)}<span>Blank canvas</span></div>`;
  return `<article class="board-card${active ? ' is-active' : ''}" data-board-id="${record.id}">
    <button class="board-thumb" data-board-open aria-label="Open ${escapeHtml(record.name)}">${thumb}</button>
    <div class="board-card-foot">
      <div class="board-card-text">
        <input class="board-card-name" data-board-rename value="${escapeHtml(record.name)}" aria-label="Board name">
        <div class="board-card-sub">${count} item${count === 1 ? '' : 's'} · ${timeAgo(record.updatedAt)}${active ? ' · open' : ''}</div>
        <select class="board-card-folder" data-board-folder aria-label="Board folder">
          ${['Unfiled', ...folders.filter((name) => name !== 'Unfiled')]
            .map((name) => `<option value="${escapeHtml(name)}"${name === folder ? ' selected' : ''}>${escapeHtml(name)}</option>`)
            .join('')}
          <option value="__new">+ New folder…</option>
        </select>
      </div>
      <div class="board-card-actions">
        <button class="icon-btn${record.starred ? ' is-starred' : ''}" data-board-star title="${record.starred ? 'Unstar' : 'Star'}" aria-label="Star board">${ic('star', 15)}</button>
        <button class="icon-btn" data-board-duplicate title="Duplicate" aria-label="Duplicate board">${ic('copy', 15)}</button>
        <button class="icon-btn" data-board-delete title="Delete" aria-label="Delete board">${ic('trash-2', 15)}</button>
      </div>
    </div>
  </article>`;
}

async function renderDashboard() {
  await flushCurrent();
  const allRecords = await listBoards();
  const folders = [...new Set(allRecords.map((record) => record.folder || 'Unfiled'))]
    .filter(Boolean)
    .sort();
  const records = dashboardFolder === 'all'
    ? allRecords
    : allRecords.filter((record) => (record.folder || 'Unfiled') === dashboardFolder);
  const body = `
    <div class="board-gallery-top">
      <button class="btn btn-primary btn-sm" data-board-new>${ic('plus', 15)} New board</button>
      <select class="board-folder-filter" data-folder-filter aria-label="Filter by folder">
        <option value="all"${dashboardFolder === 'all' ? ' selected' : ''}>All folders</option>
        ${folders.map((folder) => `<option value="${escapeHtml(folder)}"${dashboardFolder === folder ? ' selected' : ''}>${escapeHtml(folder)}</option>`).join('')}
      </select>
      <span class="board-gallery-note">${records.length} board${records.length === 1 ? '' : 's'}${dashboardFolder === 'all' ? ' on this device' : ` in ${escapeHtml(dashboardFolder)}`}</span>
    </div>
    <div class="board-gallery">${
      records.length
        ? records.map((record) => boardCard(record, folders)).join('')
        : '<div class="search-empty">No boards in this folder yet.</div>'
    }</div>`;

  openModal({
    title: 'My boards',
    subtitle: 'All boards are stored locally in this browser',
    body,
    wide: true,
    onMount: (backdrop) => {
      const root = backdrop.querySelector('.modal-body');
      root.addEventListener('click', async (event) => {
        const card = event.target.closest('[data-board-id]');
        if (!card) return;
        const id = card.dataset.boardId;
        if (event.target.closest('[data-board-open]')) {
          await openBoardById(id);
          return;
        }
        if (event.target.closest('[data-board-star]')) {
          await toggleBoardStar(id);
          await renderDashboard();
          return;
        }
        if (event.target.closest('[data-board-duplicate]')) {
          await duplicateBoard(id);
          toast('Board duplicated', { type: 'success' });
          await renderDashboard();
          return;
        }
        if (event.target.closest('[data-board-delete]')) {
          const record = (await listBoards()).find((board) => board.id === id);
          const ok = await confirmDialog({
            title: 'Delete board?',
            message: `“${record?.name || 'This board'}” and its saved versions will be removed from this device.`,
            confirmLabel: 'Delete',
            danger: true,
          });
          if (ok) {
            await deleteBoardById(id);
            toast('Board deleted');
          }
          await renderDashboard();
        }
      });
      root.addEventListener('change', async (event) => {
        const filter = event.target.closest('[data-folder-filter]');
        if (filter) {
          dashboardFolder = filter.value;
          await renderDashboard();
          return;
        }
        const folderSelect = event.target.closest('[data-board-folder]');
        if (folderSelect) {
          const card = folderSelect.closest('[data-board-id]');
          let value = folderSelect.value;
          if (value === '__new') {
            const name = window.prompt('New folder name');
            if (!name || !name.trim()) {
              await renderDashboard();
              return;
            }
            value = name.trim().slice(0, 60);
          }
          await setBoardFolder(card.dataset.boardId, value);
          dashboardFolder = value;
          await renderDashboard();
          return;
        }
        const input = event.target.closest('[data-board-rename]');
        if (!input) return;
        const card = input.closest('[data-board-id]');
        await renameBoardById(card.dataset.boardId, input.value);
        await renderDashboard();
      });
      root.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && event.target.matches('[data-board-rename]')) {
          event.preventDefault();
          event.target.blur();
        }
        event.stopPropagation();
      });
      root.querySelector('[data-board-new]')?.addEventListener('click', async () => {
        const ok = await createBoard();
        if (ok) {
          closeModal();
          toast('New board created', { type: 'success' });
        }
      });
      hydrateIcons(root);
    },
  });
}

export function openBoardDashboard() {
  if (!available) {
    toast('Board library needs IndexedDB, which this browser blocked', { type: 'error' });
    return;
  }
  renderDashboard();
}

export async function openVersionHistory() {
  if (!available) {
    toast('Version history needs IndexedDB, which this browser blocked', { type: 'error' });
    return;
  }
  await flushCurrent();
  const rows = (await versionsFor(currentId)).sort((a, b) => b.createdAt - a.createdAt);
  const body = rows.length
    ? `<div class="version-list">${rows
        .map(
          (row) => `<div class="version-row" data-version-id="${row.id}">
            <div class="version-text">
              <div class="version-name">${new Date(row.createdAt).toLocaleString()}</div>
              <div class="version-sub">${row.payload?.objects?.length || 0} items · ${row.name || 'Untitled'}</div>
            </div>
            <button class="btn btn-secondary btn-sm" data-version-restore>Restore</button>
          </div>`,
        )
        .join('')}</div>`
    : `<div class="modal-sub" style="margin:0">No snapshots yet. Versions are saved automatically while you edit.</div>`;

  openModal({
    title: 'Version history',
    subtitle: 'Local snapshots of this board (up to 25)',
    body: `<div class="board-gallery-top"><button class="btn btn-secondary btn-sm" data-version-now>${ic('timer', 15)} Save version now</button></div>${body}`,
    wide: true,
    onMount: (backdrop) => {
      const root = backdrop.querySelector('.modal-body');
      root.querySelector('[data-version-now]')?.addEventListener('click', async () => {
        await flushCurrent();
        await maybeSnapshot(true);
        toast('Version saved', { type: 'success' });
        closeModal();
        openVersionHistory();
      });
      root.addEventListener('click', async (event) => {
        const button = event.target.closest('[data-version-restore]');
        if (!button) return;
        const row = button.closest('[data-version-id]');
        const version = (await versionsFor(currentId)).find((item) => item.id === row.dataset.versionId);
        if (!version) return;
        const ok = await confirmDialog({
          title: 'Restore this version?',
          message: 'The current board will be saved as a version first, then replaced by this snapshot.',
          confirmLabel: 'Restore',
        });
        if (!ok) {
          openVersionHistory();
          return;
        }
        await maybeSnapshot(true);
        replaceBoard(clone(version.payload), { keepView: false });
        saveNow();
        await flushCurrent();
        closeModal();
        toast('Version restored', { type: 'success' });
      });
      hydrateIcons(root);
    },
  });
}

export function boardsAvailable() {
  return available;
}

export function getCurrentBoardId() {
  return currentId;
}

