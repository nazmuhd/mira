/* Multi-tab sync + lightweight local presence using BroadcastChannel.
   This is same-browser only: no server, no network. */

import { state } from './state.js';
import { applyBoardData, normalizeBoardData } from './board.js';
import { initHistory } from './history.js';
import { boardPayload } from './persist.js';
import { getCurrentBoardId } from './boards.js';
import { on, emit, debounce } from './lib.js';
import { worldToScreen, screenToWorld } from './camera.js';
import { toast } from './ui/toast.js';

const CHANNEL = 'miro-clone-tabs-v1';
const TAB_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const CURSOR_COLORS = ['#F97316', '#8B5CF6', '#14B8A6', '#EC4899', '#0EA5E9', '#EAB308'];
const TAB_NAME = `Tab ${TAB_ID.slice(-3).toUpperCase()}`;
const MY_COLOR =
  CURSOR_COLORS[[...TAB_ID].reduce((sum, char) => sum + char.charCodeAt(0), 0) % CURSOR_COLORS.length];

let channel = null;
let applyingRemote = false;
let lastRemoteToast = 0;
let lastCursorSent = 0;
const remoteTabs = new Map();
const cursorEls = new Map();

export function initSync() {
  if (typeof BroadcastChannel === 'undefined') return;
  channel = new BroadcastChannel(CHANNEL);
  let pill = null;
  let overlay = null;

  const ensureOverlay = () => {
    if (overlay && overlay.isConnected) return overlay;
    overlay = document.createElement('div');
    overlay.className = 'presence-layer';
    document.getElementById('app')?.appendChild(overlay);
    return overlay;
  };

  const remoteCursor = (id, color) => {
    let el = cursorEls.get(id);
    if (el) return el;
    el = document.createElement('div');
    el.className = 'remote-cursor';
    el.hidden = true;
    el.innerHTML = `<svg width="18" height="24" viewBox="0 0 18 24" aria-hidden="true"><path d="M2 1.5 15.5 11.2l-5.6.9 3.3 6.4-2.7 1.4-3.3-6.5-4.2 3.8V1.5z" fill="${color}" stroke="#fff" stroke-width="1.2"/></svg><span class="remote-cursor-label" style="background:${color}"></span>`;
    ensureOverlay().appendChild(el);
    cursorEls.set(id, el);
    return el;
  };

  const renderCursors = () => {
    const now = Date.now();
    for (const [id, info] of remoteTabs) {
      const el = remoteCursor(id, info.color || '#8B5CF6');
      const otherBoard = info.boardId && getCurrentBoardId() && info.boardId !== getCurrentBoardId();
      if (!info.cursor || otherBoard || now - (info.cursorTs || 0) > 5000) {
        el.hidden = true;
        continue;
      }
      el.hidden = false;
      const p = worldToScreen(info.cursor.x, info.cursor.y);
      el.style.transform = `translate(${p.x}px, ${p.y}px)`;
      const label = el.querySelector('.remote-cursor-label');
      if (label) label.textContent = info.name || 'Another tab';
    }
    for (const [id, el] of cursorEls) {
      if (!remoteTabs.has(id)) {
        el.remove();
        cursorEls.delete(id);
      }
    }
  };

  const updatePresence = () => {
    const now = Date.now();
    for (const [id, info] of remoteTabs) {
      if (now - info.ts > 14000) remoteTabs.delete(id);
    }
    if (!pill) {
      pill = document.createElement('div');
      pill.className = 'presence-pill';
      pill.hidden = true;
      pill.innerHTML = '<span class="presence-dot"></span><span data-presence-text></span>';
      document.getElementById('topbar')?.querySelector('.ml-auto')?.prepend(pill);
    }
    if (remoteTabs.size === 0) {
      if (pill) pill.hidden = true;
      renderCursors();
      return;
    }
    pill.hidden = false;
    const text = pill.querySelector('[data-presence-text]');
    if (text) text.textContent = `${remoteTabs.size} other tab${remoteTabs.size > 1 ? 's' : ''}`;
    pill.title = [...remoteTabs.values()].map((info) => info.name).join(', ');
    renderCursors();
  };

  const heartbeat = () => {
    channel.postMessage({
      type: 'presence',
      tabId: TAB_ID,
      ts: Date.now(),
      color: MY_COLOR,
      name: TAB_NAME,
      boardId: getCurrentBoardId(),
      cursor: { x: state.pointer.x, y: state.pointer.y },
    });
    updatePresence();
  };
  setInterval(heartbeat, 2500);
  heartbeat();

  const sendCursor = () => {
    if (!channel) return;
    const now = Date.now();
    if (now - lastCursorSent < 45) return;
    lastCursorSent = now;
    channel.postMessage({
      type: 'cursor',
      tabId: TAB_ID,
      ts: now,
      color: MY_COLOR,
      name: TAB_NAME,
      boardId: getCurrentBoardId(),
      cursor: { x: state.pointer.x, y: state.pointer.y },
    });
  };

  window.addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerType === 'touch') return;
      const world = screenToWorld(event.clientX, event.clientY);
      state.pointer = world;
      sendCursor();
    },
    { passive: true },
  );
  on('view', renderCursors);

  const broadcast = debounce(() => {
    if (applyingRemote || !channel) return;
    channel.postMessage({
      type: 'board',
      tabId: TAB_ID,
      ts: Date.now(),
      boardId: getCurrentBoardId(),
      payload: boardPayload(),
    });
  }, 140);

  on('change', broadcast);

  channel.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.tabId === TAB_ID) return;
    if (data.type === 'presence') {
      remoteTabs.set(data.tabId, {
        ts: data.ts || Date.now(),
        name: data.name || 'Another tab',
        color: data.color || '#8B5CF6',
        boardId: data.boardId || null,
        cursor: data.cursor || null,
        cursorTs: data.ts || Date.now(),
      });
      updatePresence();
      return;
    }
    if (data.type === 'cursor') {
      const info = remoteTabs.get(data.tabId) || { ts: Date.now(), name: data.name };
      info.cursor = data.cursor || info.cursor;
      info.cursorTs = Date.now();
      info.color = data.color || info.color;
      info.name = data.name || info.name;
      info.boardId = data.boardId || info.boardId;
      remoteTabs.set(data.tabId, info);
      renderCursors();
      return;
    }
    if (data.type !== 'board') return;
    if (data.boardId && getCurrentBoardId() && data.boardId !== getCurrentBoardId()) return;

    applyingRemote = true;
    try {
      const normalized = normalizeBoardData(data.payload || {});
      applyBoardData(normalized);
      if (data.payload?.settings) {
        state.settings.grid = data.payload.settings.grid !== false;
        state.settings.snap = data.payload.settings.snap !== false;
        state.settings.theme = data.payload.settings.theme === 'dark' || data.payload.settings.theme === 'light'
          ? data.payload.settings.theme
          : state.settings.theme;
        state.settings.bgStyle = ['dots', 'lines', 'plain'].includes(data.payload.settings.bgStyle)
          ? data.payload.settings.bgStyle
          : 'dots';
        state.settings.contrast = Boolean(data.payload.settings.contrast);
        state.settings.clipFrames = Boolean(data.payload.settings.clipFrames);
        state.settings.vectorRenderer = data.payload.settings.vectorRenderer !== false;
      }
      if (data.payload?.bg) state.board.bg = data.payload.bg;
      initHistory();
      emit('change');
      emit('selection');
      emit('view');
      const now = Date.now();
      if (now - lastRemoteToast > 5000) {
        lastRemoteToast = now;
        toast('Board updated from another tab', { type: 'success' });
      }
    } catch (error) {
      console.warn('[sync] could not apply remote board', error);
    } finally {
      setTimeout(() => {
        applyingRemote = false;
      }, 500);
    }
  });
}
