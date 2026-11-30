/* Editable table widget. Tables are native canvas objects; this module owns
   the local table editor and the create helpers used by menus/templates. */

import { state } from './state.js';
import { addObject, createTable, pollMetrics, pollOptionAt, mindmapLayout } from './board.js';
import { commit } from './history.js';
import { invalidate } from './render.js';
import { screenToWorld, worldToScreen } from './camera.js';
import { openModal, closeModal } from './ui/menus.js';
import { toast } from './ui/toast.js';
import { escapeHtml, on } from './lib.js';

export function addTableAt(x, y, rows = 3, cols = 3) {
  const table = createTable(x, y, rows, cols);
  addObject(table);
  state.selection.clear();
  state.selection.add(table.id);
  commit();
  invalidate();
  openInlineTableEditor(table);
  return table;
}

export function addTableAtCenter(rows = 3, cols = 3) {
  const point = screenToWorld(window.innerWidth / 2, window.innerHeight / 2);
  return addTableAt(point.x, point.y, rows, cols);
}

/* -------------------------------------------------------------------------- */
/* Poll widget                                                                */
/* -------------------------------------------------------------------------- */

export function createPoll(x, y, opts = {}) {
  const width = opts.w || 420;
  const height = opts.h || 300;
  return {
    id: `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    type: 'poll',
    x: x - width / 2,
    y: y - height / 2,
    w: width,
    h: height,
    question: String(opts.question || 'What should we build next?').slice(0, 240),
    options: (opts.options || ['Option A', 'Option B', 'Option C']).slice(0, 12).map((text) => ({
      text: String(text || '').slice(0, 120),
      votes: 0,
    })),
    myVote: null,
    fill: '#FFFFFF',
    textColor: '#1A1A1A',
    accent: '#4262FF',
  };
}

export function addPollAt(x, y) {
  const poll = createPoll(x, y);
  addObject(poll);
  state.selection.clear();
  state.selection.add(poll.id);
  commit();
  invalidate();
  openInlinePollEditor(poll);
  return poll;
}

export function addPollAtCenter() {
  const point = screenToWorld(window.innerWidth / 2, window.innerHeight / 2);
  return addPollAt(point.x, point.y);
}

export function votePoll(poll, index) {
  if (!poll || poll.type !== 'poll') return false;
  const option = poll.options?.[index];
  if (!option || poll.myVote === index) return false;
  if (poll.myVote != null) {
    const previous = poll.options[poll.myVote];
    if (previous) previous.votes = Math.max(0, previous.votes - 1);
  }
  option.votes = Math.max(0, option.votes + 1);
  poll.myVote = index;
  commit();
  invalidate();
  return true;
}

export function openPollEditor(poll, settings = {}) {
  if (!poll || poll.type !== 'poll') return;
  if (poll.locked) {
    toast('This poll is locked');
    return;
  }

  let question = poll.question || '';
  let options = (poll.options || []).map((option) => ({
    text: String(option.text || ''),
    votes: Math.max(0, Math.round(Number(option.votes) || 0)),
  }));
  if (options.length < 2) options = [{ text: 'Option A', votes: 0 }, { text: 'Option B', votes: 0 }];

  const optionsHtml = () => options
    .map(
      (option, index) => `<div class="poll-editor-row" data-poll-row="${index}">
        <input class="search-field" data-poll-text value="${escapeHtml(option.text)}" placeholder="Option ${index + 1}">
        <input class="poll-votes-input" type="number" min="0" step="1" data-poll-votes value="${option.votes}" aria-label="Votes for option ${index + 1}">
        <button class="icon-btn" data-poll-remove title="Remove option" aria-label="Remove option">×</button>
      </div>`,
    )
    .join('');

  openModal({
    title: 'Edit poll',
    subtitle: 'Vote on the board by clicking an option after selecting the poll.',
    floating: settings.floating !== false,
    position: floatingPosition(poll),
    body: `<label class="embed-field">Question
        <input class="search-field" data-poll-question value="${escapeHtml(question)}" maxlength="240">
      </label>
      <div class="appearance-label">Options</div>
      <div data-poll-options>${optionsHtml()}</div>
      <div class="poll-editor-actions">
        <button class="btn btn-secondary btn-sm" data-poll-add>+ Option</button>
        <button class="btn btn-secondary btn-sm" data-poll-reset>Reset votes</button>
      </div>`,
    footer: `
      <button class="btn btn-secondary" data-poll-cancel>Cancel</button>
      <button class="btn btn-primary" data-poll-save>Save poll</button>`,
    onMount: (root) => {
      const host = root.querySelector('[data-poll-options]');
      const sync = () => {
        question = root.querySelector('[data-poll-question]')?.value || '';
        host.querySelectorAll('[data-poll-row]').forEach((row) => {
          const index = Number(row.dataset.pollRow);
          if (!options[index]) return;
          options[index].text = row.querySelector('[data-poll-text]')?.value || '';
          options[index].votes = Math.max(0, Math.round(Number(row.querySelector('[data-poll-votes]')?.value) || 0));
        });
      };
      const rerender = () => {
        host.innerHTML = optionsHtml();
      };
      root.querySelector('[data-poll-add]')?.addEventListener('click', () => {
        sync();
        if (options.length >= 12) {
          toast('Polls are limited to 12 options');
          return;
        }
        options.push({ text: '', votes: 0 });
        rerender();
      });
      host.addEventListener('click', (event) => {
        const remove = event.target.closest('[data-poll-remove]');
        if (!remove) return;
        sync();
        if (options.length <= 2) {
          toast('Keep at least two options');
          return;
        }
        const row = remove.closest('[data-poll-row]');
        options.splice(Number(row.dataset.pollRow), 1);
        rerender();
      });
      root.querySelector('[data-poll-reset]')?.addEventListener('click', () => {
        sync();
        for (const option of options) option.votes = 0;
        poll.myVote = null;
        rerender();
      });
      root.querySelector('[data-poll-cancel]')?.addEventListener('click', closeModal);
      root.querySelector('[data-poll-save]')?.addEventListener('click', () => {
        sync();
        poll.question = question.slice(0, 240) || 'Poll';
        poll.options = options
          .map((option) => ({ text: option.text.slice(0, 120), votes: Math.max(0, option.votes) }))
          .slice(0, 12);
        if (poll.myVote != null && !poll.options[poll.myVote]) poll.myVote = null;
        commit();
        invalidate();
        closeModal();
        toast('Poll saved', { type: 'success' });
      });
    },
  });
}

function floatingPosition(object) {
  const point = worldToScreen(object.x, object.y);
  const width = Math.min(560, window.innerWidth - 24);
  return {
    x: Math.min(window.innerWidth - width - 12, Math.max(12, point.x + 16)),
    y: Math.min(window.innerHeight - 420, Math.max(64, point.y + 16)),
  };
}

/* -------------------------------------------------------------------------- */
/* Inline editor plumbing                                                     */
/* -------------------------------------------------------------------------- */

let activeInlineEditor = null;

/** Closing the live editor (only one can be open at a time). */
export function closeInlineEditor(save = true) {
  const editor = activeInlineEditor;
  activeInlineEditor = null;
  editor?.close(save);
}

export function hasInlineEditor() {
  return Boolean(activeInlineEditor);
}

function claimInlineEditor(close) {
  activeInlineEditor = { close };
}

function releaseInlineEditor(close) {
  if (activeInlineEditor?.close === close) activeInlineEditor = null;
}

function inlineOverlay(className, label) {
  const overlay = document.createElement('div');
  overlay.className = `inline-widget-editor ${className}`;
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-label', label);
  document.getElementById('app').appendChild(overlay);
  return overlay;
}

function placeInlineOverlay(overlay, object, { pad = 0, minWidth = 120, minHeight = 60, maxHeight = Infinity } = {}) {
  const zoom = state.camera.zoom;
  const point = worldToScreen(object.x - pad, object.y - pad);
  overlay.style.left = `${Math.round(point.x)}px`;
  overlay.style.top = `${Math.round(point.y)}px`;
  overlay.style.width = `${Math.round(Math.max(minWidth, (object.w + pad * 2) * zoom))}px`;
  overlay.style.height = `${Math.round(Math.min(maxHeight, Math.max(minHeight, (object.h + pad * 2) * zoom)))}px`;
}

function stopInlineKeys(overlay, onClose) {
  overlay.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  });
}

function cellRef(r, c) {
  let n = Math.max(0, c) + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return `${letters}${Math.max(0, r) + 1}`;
}

function parseCellRef(text) {
  const match = String(text || '').trim().toUpperCase().match(/^([A-Z]+)(\d+)$/);
  if (!match) return null;
  let c = 0;
  for (const char of match[1]) c = c * 26 + (char.charCodeAt(0) - 64);
  return { r: Number(match[2]) - 1, c: c - 1 };
}

function parseMergeRanges(text, rows, cols) {
  const merges = [];
  for (const part of String(text || '').split(',')) {
    const [startText, endText] = part.split(':');
    const start = parseCellRef(startText);
    if (!start) continue;
    const end = parseCellRef(endText) || start;
    const r = Math.min(start.r, end.r);
    const c = Math.min(start.c, end.c);
    const r2 = Math.max(start.r, end.r);
    const c2 = Math.max(start.c, end.c);
    if (r < 0 || c < 0 || r >= rows || c >= cols) continue;
    const rowSpan = Math.min(rows - r, r2 - r + 1);
    const colSpan = Math.min(cols - c, c2 - c + 1);
    if (rowSpan * colSpan <= 1) continue;
    merges.push({ r, c, rowSpan, colSpan });
  }
  return merges;
}

export function openInlineTableEditor(table) {
  if (!table || table.type !== 'table' || table.locked) {
    if (table?.locked) toast('This table is locked');
    return;
  }
  if (table.rotation || state.camera.zoom < 0.5) {
    openTableEditor(table);
    return;
  }
  closeInlineEditor(true);

  const rows = Math.max(1, table.rows || 1);
  const cols = Math.max(1, table.cols || 1);
  const weights = Array.from({ length: cols }, (_, c) => Math.max(0.4, Number(table.colWidths?.[c]) || 1));
  const merges = (table.merges || []).filter(
    (merge) => merge.r + merge.rowSpan <= rows && merge.c + merge.colSpan <= cols,
  );
  const covered = new Set();
  for (const merge of merges) {
    for (let r = merge.r; r < merge.r + merge.rowSpan; r += 1) {
      for (let c = merge.c; c < merge.c + merge.colSpan; c += 1) {
        if (r !== merge.r || c !== merge.c) covered.add(`${r}:${c}`);
      }
    }
  }

  const overlay = inlineOverlay('inline-table-editor', 'Edit table');
  state.inlineEditId = table.id;

  let changed = false;
  let cleanup = null;
  let closed = false;

  const close = (save = true) => {
    if (closed) return;
    closed = true;
    releaseInlineEditor(close);
    if (save && changed) commit();
    state.inlineEditId = null;
    cleanup?.();
    overlay.remove();
    invalidate();
  };
  claimInlineEditor(close);

  const render = () => {
    const zoom = state.camera.zoom;
    const topLeft = worldToScreen(table.x, table.y);
    const width = Math.max(80, table.w * zoom);
    const height = Math.max(40, table.h * zoom);
    overlay.style.left = `${Math.round(topLeft.x)}px`;
    overlay.style.top = `${Math.round(topLeft.y)}px`;
    overlay.style.width = `${Math.round(width)}px`;
    overlay.style.height = `${Math.round(height)}px`;
    overlay.style.gridTemplateColumns = weights.map((weight) => `${weight}fr`).join(' ');
    overlay.style.gridAutoRows = `${height / rows}px`;
    overlay.style.fontSize = `${Math.max(8, (table.fontSize || 14) * zoom)}px`;
  };

  const cellInput = (r, c, rowSpan = 1, colSpan = 1, merge = false) => {
    const input = document.createElement('input');
    input.value = String(table.cells?.[r]?.[c] ?? '');
    input.dataset.row = String(r);
    input.dataset.col = String(c);
    input.style.gridColumn = `${c + 1} / span ${colSpan}`;
    input.style.gridRow = `${r + 1} / span ${rowSpan}`;
    if (table.header && r === 0) input.classList.add('is-header');
    if (merge) input.classList.add('is-merged');
    input.addEventListener('input', () => {
      if (!table.cells[r]) table.cells[r] = [];
      table.cells[r][c] = input.value;
      changed = true;
      invalidate();
    });
    input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') {
        event.preventDefault();
        close(true);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        const inputs = [...overlay.querySelectorAll('input')];
        const index = inputs.indexOf(input);
        inputs[index + 1]?.focus();
      }
    });
    return input;
  };

  overlay.innerHTML = '';
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      if (covered.has(`${r}:${c}`)) continue;
      const merge = merges.find((item) => item.r === r && item.c === c);
      overlay.appendChild(cellInput(r, c, merge?.rowSpan || 1, merge?.colSpan || 1, Boolean(merge)));
    }
  }

  const toolbar = document.createElement('div');
  toolbar.className = 'inline-editor-toolbar';
  toolbar.innerHTML = `<button class="btn btn-secondary btn-sm" data-inline-more>More options</button><button class="btn btn-primary btn-sm" data-inline-done>Done</button>`;
  overlay.appendChild(toolbar);
  toolbar.querySelector('[data-inline-done]')?.addEventListener('click', () => close(true));
  toolbar.querySelector('[data-inline-more]')?.addEventListener('click', () => {
    close(true);
    openTableEditor(table);
  });

  const onView = () => render();
  const offView = on('view', onView);
  const onPointerDown = (event) => {
    if (!overlay.contains(event.target)) close(true);
  };
  document.addEventListener('pointerdown', onPointerDown, true);
  cleanup = () => {
    offView?.();
    document.removeEventListener('pointerdown', onPointerDown, true);
  };
  render();
  requestAnimationFrame(() => overlay.querySelector('input')?.focus());
}

export function openTableEditor(table, options = {}) {
  if (!table || table.type !== 'table') return;
  if (table.locked) {
    toast('This table is locked');
    return;
  }

  let rows = Math.max(1, table.rows || 1);
  let cols = Math.max(1, table.cols || 1);
  let header = table.header !== false;
  let headerBold = table.headerBold !== false;
  let striped = Boolean(table.striped);
  let align = ['left', 'center', 'right'].includes(table.align) ? table.align : 'left';
  let colWidths = Array.from({ length: cols }, (_, c) => Number(table.colWidths?.[c]) || 1);
  let mergesText = (table.merges || [])
    .map((merge) => `${cellRef(merge.r, merge.c)}:${cellRef(merge.r + merge.rowSpan - 1, merge.c + merge.colSpan - 1)}`)
    .join(', ');
  let cells = Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => String(table.cells?.[r]?.[c] ?? '')),
  );

  const syncFromDom = (root) => {
    root.querySelectorAll('[data-cell]').forEach((input) => {
      const r = Number(input.dataset.row);
      const c = Number(input.dataset.col);
      if (cells[r]?.[c] !== undefined) cells[r][c] = input.value;
    });
    root.querySelectorAll('[data-col-width]').forEach((input) => {
      const c = Number(input.dataset.colWidth);
      if (colWidths[c] !== undefined) {
        colWidths[c] = Math.max(0.4, Math.min(4, Number(input.value) || 1));
      }
    });
    const mergesInput = root.querySelector('[data-merges]');
    if (mergesInput) mergesText = mergesInput.value;
  };

  const gridHtml = () => `<table class="table-editor-grid">
    <tbody>
      ${Array.from({ length: rows }, (_, r) => `<tr>
        ${Array.from({ length: cols }, (_, c) => `<td class="${header && r === 0 ? 'is-header' : ''}">
          <input data-cell data-row="${r}" data-col="${c}" value="${escapeHtml(cells[r]?.[c] ?? '')}"
            aria-label="Row ${r + 1} column ${c + 1}">
        </td>`).join('')}
      </tr>`).join('')}
    </tbody>
  </table>`;

  const renderGrid = (root) => {
    const host = root.querySelector('[data-table-grid]');
    if (host) host.innerHTML = gridHtml();
  };

  const widthsHtml = () => Array.from({ length: cols }, (_, c) => `<label class="table-width-cell">
      <span>${cellRef(0, c).replace('1', '')}</span>
      <input type="number" min="0.4" max="4" step="0.1" data-col-width="${c}" value="${colWidths[c] || 1}" aria-label="Column ${c + 1} width">
    </label>`).join('');

  const renderWidths = (root) => {
    const host = root.querySelector('[data-col-widths]');
    if (host) host.innerHTML = widthsHtml();
  };

  openModal({
    title: 'Edit table',
    subtitle: 'Edit cells, add rows or columns, then save. Tables stay editable after export/import.',
    wide: true,
    floating: options.floating !== false,
    position: floatingPosition(table),
    body: `<div class="table-editor">
      <div class="table-editor-toolbar">
        <button class="btn btn-secondary btn-sm" data-add-row>+ Row</button>
        <button class="btn btn-secondary btn-sm" data-add-col>+ Column</button>
        <button class="btn btn-secondary btn-sm" data-remove-row>− Row</button>
        <button class="btn btn-secondary btn-sm" data-remove-col>− Column</button>
        <label class="appearance-check" style="margin-left:auto">
          <input type="checkbox" data-header-toggle ${header ? 'checked' : ''}>
          <span>Header row</span>
        </label>
      </div>
      <div data-table-grid>${gridHtml()}</div>
      <div class="appearance-section" style="margin-top:12px">
        <div class="appearance-label">Column widths</div>
        <div class="table-width-row" data-col-widths>${widthsHtml()}</div>
      </div>
      <div class="appearance-section">
        <div class="appearance-label">Formatting</div>
        <label class="appearance-check">
          <input type="checkbox" data-header-bold ${headerBold ? 'checked' : ''}>
          <span>Bold header text</span>
        </label>
        <label class="appearance-check">
          <input type="checkbox" data-striped ${striped ? 'checked' : ''}>
          <span>Striped rows</span>
        </label>
        <div class="appearance-row" style="margin-top:8px">
          ${['left', 'center', 'right'].map((value) => `<button class="appearance-opt${align === value ? ' is-active' : ''}" data-table-align="${value}">${value[0].toUpperCase() + value.slice(1)}</button>`).join('')}
        </div>
      </div>
      <label class="embed-field">Merged ranges
        <input class="search-field" data-merges value="${escapeHtml(mergesText)}" placeholder="A1:B2, C3:D3">
      </label>
    </div>`,
    footer: `
      <button class="btn btn-secondary" data-table-cancel>Cancel</button>
      <button class="btn btn-primary" data-table-save>Save table</button>`,
    onMount: (root) => {
      const body = root.querySelector('.table-editor');
      body.addEventListener('input', (event) => {
        const input = event.target.closest('[data-cell]');
        if (!input) return;
        const r = Number(input.dataset.row);
        const c = Number(input.dataset.col);
        if (cells[r]?.[c] !== undefined) cells[r][c] = input.value;
      });
      body.addEventListener('click', (event) => {
        if (event.target.closest('[data-add-row]')) {
          syncFromDom(root);
          if (rows >= 40) {
            toast('Tables are limited to 40 rows');
            return;
          }
          rows += 1;
          cells.push(Array.from({ length: cols }, () => ''));
          renderGrid(root);
          return;
        }
        if (event.target.closest('[data-add-col]')) {
          syncFromDom(root);
          if (cols >= 12) {
            toast('Tables are limited to 12 columns');
            return;
          }
          cols += 1;
          for (const row of cells) row.push('');
          colWidths.push(1);
          renderGrid(root);
          renderWidths(root);
          return;
        }
        if (event.target.closest('[data-remove-row]')) {
          syncFromDom(root);
          if (rows <= 1) return;
          rows -= 1;
          cells.pop();
          renderGrid(root);
          return;
        }
        if (event.target.closest('[data-remove-col]')) {
          syncFromDom(root);
          if (cols <= 1) return;
          cols -= 1;
          for (const row of cells) row.pop();
          colWidths.pop();
          renderGrid(root);
          renderWidths(root);
        }
        if (event.target.closest('[data-table-align]')) {
          align = event.target.closest('[data-table-align]').dataset.tableAlign;
          root.querySelectorAll('[data-table-align]').forEach((button) => {
            button.classList.toggle('is-active', button.dataset.tableAlign === align);
          });
          return;
        }
      });
      body.addEventListener('change', (event) => {
        if (event.target.matches('[data-header-bold]')) {
          headerBold = event.target.checked;
          return;
        }
        if (event.target.matches('[data-striped]')) {
          striped = event.target.checked;
          return;
        }
        if (!event.target.matches('[data-header-toggle]')) return;
        syncFromDom(root);
        header = event.target.checked;
        renderGrid(root);
      });
      root.querySelector('[data-table-cancel]')?.addEventListener('click', closeModal);
      root.querySelector('[data-table-save]')?.addEventListener('click', () => {
        syncFromDom(root);
        table.rows = rows;
        table.cols = cols;
        table.header = header;
        table.headerBold = headerBold;
        table.striped = striped;
        table.align = align;
        table.colWidths = colWidths.slice(0, cols);
        table.merges = parseMergeRanges(mergesText, rows, cols);
        table.cells = cells.map((row) => row.map((value) => String(value)));
        commit();
        invalidate();
        closeModal();
        toast('Table saved', { type: 'success' });
      });
    },
  });
}

/* -------------------------------------------------------------------------- */
/* Kanban widget                                                              */
/* -------------------------------------------------------------------------- */

export function createKanban(x, y, opts = {}) {
  const width = opts.w || 860;
  const height = opts.h || 520;
  const columns = (opts.columns || [
    { title: 'To do', cards: [] },
    { title: 'In progress', cards: [] },
    { title: 'Done', cards: [] },
  ]).slice(0, 8).map((column) => ({
    title: String(column?.title || 'Column').slice(0, 60),
    cards: (column?.cards || []).slice(0, 30).map((card) => ({
      text: String(typeof card === 'string' ? card : card?.text || '').slice(0, 200),
    })),
  }));
  return {
    id: `k_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    type: 'kanban',
    x: x - width / 2,
    y: y - height / 2,
    w: width,
    h: height,
    columns,
    fill: '#F4F5F9',
    columnFill: '#FFFFFF',
    cardFill: '#FFFFFF',
    textColor: '#1A1A1A',
    accent: '#4262FF',
  };
}

export function addKanbanAt(x, y) {
  const board = createKanban(x, y);
  addObject(board);
  state.selection.clear();
  state.selection.add(board.id);
  commit();
  invalidate();
  openInlineKanbanEditor(board);
  return board;
}

export function addKanbanAtCenter() {
  const point = screenToWorld(window.innerWidth / 2, window.innerHeight / 2);
  return addKanbanAt(point.x, point.y);
}

export function openKanbanEditor(board, options = {}) {
  if (!board || board.type !== 'kanban') return;
  if (board.locked) {
    toast('This board is locked');
    return;
  }

  let columns = (board.columns || []).map((column) => ({
    title: String(column.title || 'Column'),
    cards: (column.cards || []).map((card) => ({ text: String(card.text || '') })),
  }));
  if (!columns.length) columns = [{ title: 'To do', cards: [] }];

  const columnsHtml = () => columns
    .map(
      (column, ci) => `<section class="kanban-editor-col" data-kanban-col="${ci}">
        <div class="kanban-editor-col-head">
          <input class="search-field" data-kanban-title value="${escapeHtml(column.title)}" placeholder="Column title" aria-label="Column title">
          <button class="icon-btn" data-kanban-remove-col title="Remove column" aria-label="Remove column">×</button>
        </div>
        <div class="kanban-editor-cards">
          ${column.cards
            .map(
              (card, ri) => `<div class="kanban-editor-card" data-kanban-card="${ri}">
                <input class="search-field" data-kanban-card-text value="${escapeHtml(card.text)}" placeholder="Card text" aria-label="Card text">
                <button class="icon-btn" data-kanban-move-left title="Move to previous column" aria-label="Move to previous column">←</button>
                <button class="icon-btn" data-kanban-move-right title="Move to next column" aria-label="Move to next column">→</button>
                <button class="icon-btn" data-kanban-remove-card title="Remove card" aria-label="Remove card">×</button>
              </div>`,
            )
            .join('')}
        </div>
        <button class="btn btn-secondary btn-sm" data-kanban-add-card>+ Card</button>
      </section>`,
    )
    .join('');

  openModal({
    title: 'Edit Kanban board',
    subtitle: 'Edit columns and cards, add or remove them, and move cards between columns.',
    wide: true,
    floating: options.floating !== false,
    position: floatingPosition(board),
    body: `<div class="kanban-editor">
      <div class="kanban-editor-grid" data-kanban-grid>${columnsHtml()}</div>
      <button class="btn btn-secondary btn-sm" data-kanban-add-col>+ Column</button>
    </div>`,
    footer: `
      <button class="btn btn-secondary" data-kanban-cancel>Cancel</button>
      <button class="btn btn-primary" data-kanban-save>Save board</button>`,
    onMount: (root) => {
      const grid = root.querySelector('[data-kanban-grid]');
      const sync = () => {
        grid.querySelectorAll('[data-kanban-col]').forEach((section) => {
          const ci = Number(section.dataset.kanbanCol);
          if (!columns[ci]) return;
          columns[ci].title = section.querySelector('[data-kanban-title]')?.value || 'Column';
          section.querySelectorAll('[data-kanban-card]').forEach((cardEl) => {
            const ri = Number(cardEl.dataset.kanbanCard);
            if (!columns[ci].cards[ri]) return;
            columns[ci].cards[ri].text = cardEl.querySelector('[data-kanban-card-text]')?.value || '';
          });
        });
      };
      const rerender = () => {
        grid.innerHTML = columnsHtml();
      };
      grid.addEventListener('click', (event) => {
        const section = event.target.closest('[data-kanban-col]');
        if (!section) return;
        const ci = Number(section.dataset.kanbanCol);
        const cardEl = event.target.closest('[data-kanban-card]');
        const ri = cardEl ? Number(cardEl.dataset.kanbanCard) : -1;

        if (event.target.closest('[data-kanban-add-card]')) {
          sync();
          if (columns[ci].cards.length >= 30) {
            toast('Columns are limited to 30 cards');
            return;
          }
          columns[ci].cards.push({ text: '' });
          rerender();
          return;
        }
        if (event.target.closest('[data-kanban-remove-card]') && ri >= 0) {
          sync();
          columns[ci].cards.splice(ri, 1);
          rerender();
          return;
        }
        if (event.target.closest('[data-kanban-move-left]') && ri >= 0) {
          sync();
          if (ci <= 0) return;
          const [card] = columns[ci].cards.splice(ri, 1);
          columns[ci - 1].cards.push(card);
          rerender();
          return;
        }
        if (event.target.closest('[data-kanban-move-right]') && ri >= 0) {
          sync();
          if (ci >= columns.length - 1) return;
          const [card] = columns[ci].cards.splice(ri, 1);
          columns[ci + 1].cards.push(card);
          rerender();
          return;
        }
        if (event.target.closest('[data-kanban-remove-col]')) {
          sync();
          if (columns.length <= 1) {
            toast('Keep at least one column');
            return;
          }
          columns.splice(ci, 1);
          rerender();
        }
      });
      root.querySelector('[data-kanban-add-col]')?.addEventListener('click', () => {
        sync();
        if (columns.length >= 8) {
          toast('Kanban boards are limited to 8 columns');
          return;
        }
        columns.push({ title: `Column ${columns.length + 1}`, cards: [] });
        rerender();
      });
      root.querySelector('[data-kanban-cancel]')?.addEventListener('click', closeModal);
      root.querySelector('[data-kanban-save]')?.addEventListener('click', () => {
        sync();
        board.columns = columns.map((column) => ({
          title: column.title.slice(0, 60) || 'Column',
          cards: column.cards
            .map((card) => ({ text: card.text.slice(0, 200) }))
            .filter((card) => card.text.trim())
            .slice(0, 30),
        }));
        commit();
        invalidate();
        closeModal();
        toast('Kanban board saved', { type: 'success' });
      });
    },
  });
}

/* -------------------------------------------------------------------------- */
/* Card widget                                                                */
/* -------------------------------------------------------------------------- */

export function createCard(x, y, opts = {}) {
  const width = opts.w || 340;
  const height = opts.h || 240;
  return {
    id: `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    type: 'card',
    x: x - width / 2,
    y: y - height / 2,
    w: width,
    h: height,
    title: String(opts.title || 'New card').slice(0, 120),
    body: String(opts.body || '').slice(0, 2000),
    checklist: (opts.checklist || []).slice(0, 20).map((item) => ({
      text: String(typeof item === 'string' ? item : item?.text || '').slice(0, 120),
      done: Boolean(typeof item === 'object' ? item?.done : false),
    })),
    fill: opts.fill || '#FFFFFF',
    accent: opts.accent || '#4262FF',
    textColor: opts.textColor || '#1A1A1A',
  };
}

export function addCardAt(x, y) {
  const card = createCard(x, y);
  addObject(card);
  state.selection.clear();
  state.selection.add(card.id);
  commit();
  invalidate();
  openInlineCardEditor(card);
  return card;
}

export function addCardAtCenter() {
  const point = screenToWorld(window.innerWidth / 2, window.innerHeight / 2);
  return addCardAt(point.x, point.y);
}

export function openInlineCardEditor(card) {
  if (!card || card.type !== 'card' || card.locked) {
    if (card?.locked) toast('This card is locked');
    return;
  }
  if (card.rotation || state.camera.zoom < 0.5) {
    openCardEditor(card);
    return;
  }
  closeInlineEditor(true);
  state.inlineEditId = card.id;

  const overlay = inlineOverlay('inline-card-editor', 'Edit card');
  overlay.innerHTML = `
    <input class="card-inline-title" data-card-inline-title value="${escapeHtml(card.title || '')}" maxlength="120" aria-label="Card title">
    <textarea class="card-inline-body" data-card-inline-body maxlength="2000" aria-label="Card description" placeholder="Description">${escapeHtml(card.body || '')}</textarea>
    <div class="card-inline-checks">
      ${(card.checklist || [])
        .map(
          (item, index) => `<label class="card-inline-check">
            <input type="checkbox" data-inline-done="${index}" ${item.done ? 'checked' : ''}>
            <input data-inline-check-text="${index}" value="${escapeHtml(item.text)}">
          </label>`,
        )
        .join('')}
    </div>
    <div class="inline-editor-toolbar">
      <button class="btn btn-secondary btn-sm" data-inline-more>More</button>
      <button class="btn btn-primary btn-sm" data-inline-done>Done</button>
    </div>`;

  let changed = false;
  let closed = false;
  const title = overlay.querySelector('[data-card-inline-title]');
  const body = overlay.querySelector('[data-card-inline-body]');
  const close = (save = true) => {
    if (closed) return;
    closed = true;
    releaseInlineEditor(close);
    if (save && changed) commit();
    state.inlineEditId = null;
    offView?.();
    document.removeEventListener('pointerdown', onDown, true);
    overlay.remove();
    invalidate();
  };
  claimInlineEditor(close);
  const onDown = (event) => {
    if (!overlay.contains(event.target)) close(true);
  };
  const render = () => {
    const zoom = state.camera.zoom;
    const point = worldToScreen(card.x, card.y);
    overlay.style.left = `${Math.round(point.x)}px`;
    overlay.style.top = `${Math.round(point.y)}px`;
    overlay.style.width = `${Math.max(160, card.w * zoom)}px`;
    overlay.style.height = `${Math.max(120, card.h * zoom)}px`;
    overlay.style.fontSize = `${Math.max(8, (card.fontSize || 14) * zoom)}px`;
  };
  const sync = () => {
    card.title = title.value.slice(0, 120);
    card.body = body.value.slice(0, 2000);
    card.checklist = [...overlay.querySelectorAll('[data-inline-check-text]')].map((input, index) => ({
      text: input.value.slice(0, 120),
      done: Boolean(overlay.querySelector(`[data-inline-done="${index}"]`)?.checked),
    })).filter((item) => item.text.trim());
    changed = true;
    invalidate();
  };
  overlay.addEventListener('input', sync);
  overlay.addEventListener('change', sync);
  overlay.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    }
  });
  overlay.querySelector('[data-inline-done]')?.addEventListener('click', () => close(true));
  overlay.querySelector('[data-inline-more]')?.addEventListener('click', () => {
    close(true);
    openCardEditor(card);
  });
  const offView = on('view', render);
  document.addEventListener('pointerdown', onDown, true);
  render();
  requestAnimationFrame(() => title?.focus());
}

export function openCardEditor(card, options = {}) {
  if (!card || card.type !== 'card') return;
  if (card.locked) {
    toast('This card is locked');
    return;
  }

  let title = card.title || '';
  let body = card.body || '';
  let checklist = (card.checklist || []).map((item) => ({ text: item.text || '', done: Boolean(item.done) }));

  const checklistHtml = () => checklist
    .map(
      (item, index) => `<div class="card-check-row" data-card-item="${index}">
        <input type="checkbox" data-card-done ${item.done ? 'checked' : ''} aria-label="Done">
        <input class="search-field" data-card-text value="${escapeHtml(item.text)}" placeholder="Checklist item">
        <button class="icon-btn" data-card-remove title="Remove item" aria-label="Remove item">×</button>
      </div>`,
    )
    .join('');

  openModal({
    title: 'Edit card',
    subtitle: 'Title, description and a local checklist.',
    floating: options.floating !== false,
    position: floatingPosition(card),
    body: `<label class="embed-field">Title
        <input class="search-field" data-card-title value="${escapeHtml(title)}" maxlength="120">
      </label>
      <label class="embed-field">Description
        <textarea class="comment-input" data-card-body maxlength="2000" placeholder="Add a description…">${escapeHtml(body)}</textarea>
      </label>
      <div class="appearance-label">Checklist</div>
      <div data-card-checklist>${checklistHtml()}</div>
      <button class="btn btn-secondary btn-sm" data-card-add>+ Checklist item</button>`,
    footer: `
      <button class="btn btn-secondary" data-card-cancel>Cancel</button>
      <button class="btn btn-primary" data-card-save>Save card</button>`,
    onMount: (root) => {
      const host = root.querySelector('[data-card-checklist]');
      const sync = () => {
        title = root.querySelector('[data-card-title]')?.value || '';
        body = root.querySelector('[data-card-body]')?.value || '';
        host.querySelectorAll('[data-card-item]').forEach((row) => {
          const index = Number(row.dataset.cardItem);
          if (!checklist[index]) return;
          checklist[index].done = Boolean(row.querySelector('[data-card-done]')?.checked);
          checklist[index].text = row.querySelector('[data-card-text]')?.value || '';
        });
      };
      const rerender = () => {
        host.innerHTML = checklistHtml();
      };
      root.querySelector('[data-card-add]')?.addEventListener('click', () => {
        sync();
        if (checklist.length >= 20) {
          toast('Cards are limited to 20 checklist items');
          return;
        }
        checklist.push({ text: '', done: false });
        rerender();
      });
      host.addEventListener('click', (event) => {
        const remove = event.target.closest('[data-card-remove]');
        if (!remove) return;
        sync();
        checklist.splice(Number(remove.closest('[data-card-item]').dataset.cardItem), 1);
        rerender();
      });
      root.querySelector('[data-card-cancel]')?.addEventListener('click', closeModal);
      root.querySelector('[data-card-save]')?.addEventListener('click', () => {
        sync();
        card.title = title.slice(0, 120) || 'Card';
        card.body = body.slice(0, 2000);
        card.checklist = checklist
          .map((item) => ({ text: item.text.slice(0, 120), done: Boolean(item.done) }))
          .filter((item) => item.text.trim())
          .slice(0, 20);
        commit();
        invalidate();
        closeModal();
        toast('Card saved', { type: 'success' });
      });
    },
  });
}

/* -------------------------------------------------------------------------- */
/* Mind map widget                                                            */
/* -------------------------------------------------------------------------- */

export function createMindmap(x, y, opts = {}) {
  const width = opts.w || 660;
  const height = opts.h || 460;
  return {
    id: `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    type: 'mindmap',
    x: x - width / 2,
    y: y - height / 2,
    w: width,
    h: height,
    title: String(opts.title || 'Central idea').slice(0, 120),
    branches: (opts.branches || ['Branch 1', 'Branch 2', 'Branch 3', 'Branch 4'])
      .slice(0, 8)
      .map((branch) => ({
        text: String(typeof branch === 'string' ? branch : branch?.text || '').slice(0, 120),
        children: Array.isArray(branch?.children)
          ? branch.children
              .map((child) => String(typeof child === 'string' ? child : child?.text || '').slice(0, 80))
              .filter(Boolean)
              .slice(0, 6)
          : [],
      })),
    accent: opts.accent || '#4262FF',
    textColor: opts.textColor || '#1A1A1A',
    branchFill: opts.branchFill || '#FFFFFF',
  };
}

export function addMindmapAt(x, y) {
  const map = createMindmap(x, y);
  addObject(map);
  state.selection.clear();
  state.selection.add(map.id);
  commit();
  invalidate();
  openInlineMindmapEditor(map);
  return map;
}

export function addMindmapAtCenter() {
  const point = screenToWorld(window.innerWidth / 2, window.innerHeight / 2);
  return addMindmapAt(point.x, point.y);
}

export function openMindmapEditor(map, options = {}) {
  if (!map || map.type !== 'mindmap') return;
  if (map.locked) {
    toast('This mind map is locked');
    return;
  }

  let title = map.title || '';
  let branches = (map.branches || []).map((branch) => ({
    text: String(typeof branch === 'string' ? branch : branch?.text || ''),
    children: Array.isArray(branch?.children)
      ? branch.children.map((child) => String(typeof child === 'string' ? child : child?.text || ''))
      : [],
  }));
  if (branches.length < 2) {
    branches = [
      { text: 'Branch 1', children: [] },
      { text: 'Branch 2', children: [] },
    ];
  }

  const branchesHtml = () => branches
    .map(
      (branch, index) => `<div class="mindmap-editor-row" data-mind-branch="${index}">
        <input class="search-field" data-mind-text value="${escapeHtml(branch.text)}" placeholder="Branch ${index + 1}">
        <input class="search-field" data-mind-children value="${escapeHtml(branch.children.join(', '))}" placeholder="Sub-branches (comma separated)">
        <button class="icon-btn" data-mind-remove title="Remove branch" aria-label="Remove branch">×</button>
      </div>`,
    )
    .join('');

  openModal({
    title: 'Edit mind map',
    subtitle: 'A central idea with branches and optional sub-branches arranged around it.',
    floating: options.floating !== false,
    position: floatingPosition(map),
    body: `<label class="embed-field">Central idea
        <input class="search-field" data-mind-title value="${escapeHtml(title)}" maxlength="120">
      </label>
      <div class="appearance-label">Branches</div>
      <div data-mind-branches>${branchesHtml()}</div>
      <button class="btn btn-secondary btn-sm" data-mind-add>+ Branch</button>`,
    footer: `
      <button class="btn btn-secondary" data-mind-cancel>Cancel</button>
      <button class="btn btn-primary" data-mind-save>Save mind map</button>`,
    onMount: (root) => {
      const host = root.querySelector('[data-mind-branches]');
      const sync = () => {
        title = root.querySelector('[data-mind-title]')?.value || '';
        host.querySelectorAll('[data-mind-branch]').forEach((row) => {
          const index = Number(row.dataset.mindBranch);
          if (!branches[index]) return;
          branches[index].text = row.querySelector('[data-mind-text]')?.value || '';
          branches[index].children = (row.querySelector('[data-mind-children]')?.value || '')
            .split(',')
            .map((child) => child.trim())
            .filter(Boolean);
        });
      };
      const rerender = () => {
        host.innerHTML = branchesHtml();
      };
      root.querySelector('[data-mind-add]')?.addEventListener('click', () => {
        sync();
        if (branches.length >= 8) {
          toast('Mind maps are limited to 8 branches');
          return;
        }
        branches.push({ text: '', children: [] });
        rerender();
      });
      host.addEventListener('click', (event) => {
        const remove = event.target.closest('[data-mind-remove]');
        if (!remove) return;
        sync();
        if (branches.length <= 2) {
          toast('Keep at least two branches');
          return;
        }
        branches.splice(Number(remove.closest('[data-mind-branch]').dataset.mindBranch), 1);
        rerender();
      });
      root.querySelector('[data-mind-cancel]')?.addEventListener('click', closeModal);
      root.querySelector('[data-mind-save]')?.addEventListener('click', () => {
        sync();
        map.title = title.slice(0, 120) || 'Central idea';
        map.branches = branches
          .map((branch) => ({
            text: branch.text.slice(0, 120),
            children: branch.children
              .map((child) => child.slice(0, 80))
              .filter(Boolean)
              .slice(0, 6),
          }))
          .filter((branch) => branch.text.trim())
          .slice(0, 8);
        if (map.branches.length < 2) {
          map.branches = [
            { text: 'Branch 1', children: [] },
            { text: 'Branch 2', children: [] },
          ];
        }
        commit();
        invalidate();
        closeModal();
        toast('Mind map saved', { type: 'success' });
      });
    },
  });
}




/* -------------------------------------------------------------------------- */
/* Inline poll / Kanban / mind-map editors                                    */
/* -------------------------------------------------------------------------- */

export function openInlinePollEditor(poll) {
  if (!poll || poll.type !== 'poll' || poll.locked) {
    if (poll?.locked) toast('This poll is locked');
    return;
  }
  if (poll.rotation || state.camera.zoom < 0.5) {
    openPollEditor(poll);
    return;
  }
  closeInlineEditor(true);
  if (!Array.isArray(poll.options) || poll.options.length < 2) {
    poll.options = [{ text: 'Option A', votes: 0 }, { text: 'Option B', votes: 0 }];
  }
  state.inlineEditId = poll.id;

  const overlay = inlineOverlay('inline-poll-editor', 'Edit poll');
  overlay.innerHTML = `
    <input class="poll-inline-question" data-poll-inline-question maxlength="240" aria-label="Poll question" value="${escapeHtml(poll.question || '')}">
    <div class="poll-inline-options" data-poll-inline-options></div>
    <div class="inline-editor-toolbar">
      <button class="btn btn-secondary btn-sm" data-poll-inline-add>+ Option</button>
      <button class="btn btn-secondary btn-sm" data-inline-more>More</button>
      <button class="btn btn-primary btn-sm" data-inline-done>Done</button>
    </div>`;
  const host = overlay.querySelector('[data-poll-inline-options]');
  let changed = false;
  let closed = false;

  const rowsHtml = () => poll.options
    .map((option, index) => `<div class="poll-inline-row" data-poll-inline-row="${index}">
        <input data-poll-inline-text value="${escapeHtml(option.text || '')}" placeholder="Option ${index + 1}" maxlength="120" aria-label="Option ${index + 1}">
        <input type="number" min="0" step="1" data-poll-inline-votes value="${Math.max(0, Math.round(Number(option.votes) || 0))}" aria-label="Votes for option ${index + 1}">
        <button class="icon-btn" data-poll-inline-remove title="Remove option" aria-label="Remove option" ${poll.options.length <= 2 ? 'disabled' : ''}>&times;</button>
      </div>`)
    .join('');

  const sync = () => {
    poll.question = (overlay.querySelector('[data-poll-inline-question]')?.value || '').slice(0, 240);
    overlay.querySelectorAll('[data-poll-inline-row]').forEach((row) => {
      const index = Number(row.dataset.pollInlineRow);
      if (!poll.options[index]) return;
      poll.options[index].text = (row.querySelector('[data-poll-inline-text]')?.value || '').slice(0, 120);
      poll.options[index].votes = Math.max(
        0,
        Math.round(Number(row.querySelector('[data-poll-inline-votes]')?.value) || 0),
      );
    });
    changed = true;
    invalidate();
  };

  const render = () => {
    placeInlineOverlay(overlay, poll, {
      minWidth: 230,
      minHeight: 150,
      maxHeight: Math.max(180, window.innerHeight - 96),
    });
    const zoom = state.camera.zoom;
    overlay.style.fontSize = `${Math.max(9, 14 * zoom)}px`;
    overlay.querySelector('.poll-inline-question').style.fontSize = `${Math.max(11, 17 * zoom)}px`;
  };

  const rerender = () => {
    host.innerHTML = rowsHtml();
    render();
  };

  const close = (save = true) => {
    if (closed) return;
    closed = true;
    releaseInlineEditor(close);
    if (save && changed) commit();
    state.inlineEditId = null;
    offView?.();
    document.removeEventListener('pointerdown', onDown, true);
    overlay.remove();
    invalidate();
  };
  claimInlineEditor(close);

  overlay.addEventListener('input', sync);

  host.addEventListener('click', (event) => {
    const remove = event.target.closest('[data-poll-inline-remove]');
    if (!remove) return;
    sync();
    if (poll.options.length <= 2) {
      toast('Keep at least two options');
      return;
    }
    const row = remove.closest('[data-poll-inline-row]');
    poll.options.splice(Number(row.dataset.pollInlineRow), 1);
    if (poll.myVote != null && poll.myVote >= poll.options.length) poll.myVote = null;
    rerender();
  });

  overlay.querySelector('[data-poll-inline-add]')?.addEventListener('click', () => {
    sync();
    if (poll.options.length >= 12) {
      toast('Polls are limited to 12 options');
      return;
    }
    poll.options.push({ text: '', votes: 0 });
    rerender();
    const inputs = host.querySelectorAll('[data-poll-inline-text]');
    inputs[inputs.length - 1]?.focus();
  });
  overlay.querySelector('[data-inline-done]')?.addEventListener('click', () => close(true));
  overlay.querySelector('[data-inline-more]')?.addEventListener('click', () => {
    close(true);
    openPollEditor(poll);
  });

  stopInlineKeys(overlay, () => close(true));
  const onDown = (event) => {
    if (!overlay.contains(event.target)) close(true);
  };
  const offView = on('view', render);
  document.addEventListener('pointerdown', onDown, true);

  rerender();
  requestAnimationFrame(() => overlay.querySelector('[data-poll-inline-question]')?.focus());
}

export function openInlineKanbanEditor(board) {
  if (!board || board.type !== 'kanban' || board.locked) {
    if (board?.locked) toast('This board is locked');
    return;
  }
  if (board.rotation || state.camera.zoom < 0.5) {
    openKanbanEditor(board);
    return;
  }
  closeInlineEditor(true);
  if (!Array.isArray(board.columns) || !board.columns.length) {
    board.columns = [{ title: 'To do', cards: [] }];
  }
  state.inlineEditId = board.id;

  const overlay = inlineOverlay('inline-kanban-editor', 'Edit Kanban board');
  overlay.innerHTML = `
    <div class="kanban-inline-grid" data-kanban-inline-grid></div>
    <div class="inline-editor-toolbar">
      <button class="btn btn-secondary btn-sm" data-kanban-inline-add-col>+ Column</button>
      <button class="btn btn-secondary btn-sm" data-inline-more>More</button>
      <button class="btn btn-primary btn-sm" data-inline-done>Done</button>
    </div>`;
  const grid = overlay.querySelector('[data-kanban-inline-grid]');
  let changed = false;
  let closed = false;

  const columnsHtml = () => board.columns
    .map((column, ci) => `<section class="kanban-inline-col" data-kanban-inline-col="${ci}">
        <div class="kanban-inline-col-head">
          <input data-kanban-inline-title value="${escapeHtml(column.title || '')}" maxlength="60" placeholder="Column" aria-label="Column title">
          <button class="icon-btn" data-kanban-inline-remove-col title="Remove column" aria-label="Remove column" ${board.columns.length <= 1 ? 'disabled' : ''}>&times;</button>
        </div>
        <div class="kanban-inline-cards">
          ${(column.cards || [])
            .map(
              (card, ri) => `<input class="kanban-inline-card" data-kanban-inline-card="${ri}" value="${escapeHtml(card.text || '')}" maxlength="200" placeholder="Card" aria-label="Card">`,
            )
            .join('')}
        </div>
        <button class="kanban-inline-add-card" data-kanban-inline-add-card>+ Card</button>
      </section>`)
    .join('');

  const sync = () => {
    grid.querySelectorAll('[data-kanban-inline-col]').forEach((section) => {
      const ci = Number(section.dataset.kanbanInlineCol);
      const column = board.columns[ci];
      if (!column) return;
      column.title = (section.querySelector('[data-kanban-inline-title]')?.value || '').slice(0, 60) || 'Column';
      section.querySelectorAll('[data-kanban-inline-card]').forEach((input) => {
        const ri = Number(input.dataset.kanbanInlineCard);
        if (!column.cards?.[ri]) return;
        column.cards[ri].text = input.value.slice(0, 200);
      });
    });
    changed = true;
    invalidate();
  };

  const render = () => {
    placeInlineOverlay(overlay, board, {
      minWidth: 260,
      minHeight: 160,
      maxHeight: Math.max(200, window.innerHeight - 96),
    });
    const zoom = state.camera.zoom;
    overlay.style.fontSize = `${Math.max(9, 13 * zoom)}px`;
    overlay.style.setProperty('--inline-gap', `${Math.max(4, 12 * zoom)}px`);
    overlay.style.setProperty('--inline-pad', `${Math.max(6, 16 * zoom)}px`);
  };

  const rerender = () => {
    grid.innerHTML = columnsHtml();
    render();
  };

  const close = (save = true) => {
    if (closed) return;
    closed = true;
    releaseInlineEditor(close);
    if (save && changed) commit();
    state.inlineEditId = null;
    offView?.();
    document.removeEventListener('pointerdown', onDown, true);
    overlay.remove();
    invalidate();
  };
  claimInlineEditor(close);

  overlay.addEventListener('input', sync);

  grid.addEventListener('click', (event) => {
    const section = event.target.closest('[data-kanban-inline-col]');
    if (!section) return;
    const ci = Number(section.dataset.kanbanInlineCol);
    const column = board.columns[ci];
    if (!column) return;

    if (event.target.closest('[data-kanban-inline-add-card]')) {
      sync();
      if (!column.cards) column.cards = [];
      if (column.cards.length >= 30) {
        toast('Columns are limited to 30 cards');
        return;
      }
      column.cards.push({ text: '' });
      rerender();
      const inputs = grid.querySelectorAll(`[data-kanban-inline-col="${ci}"] [data-kanban-inline-card]`);
      inputs[inputs.length - 1]?.focus();
      return;
    }
    if (event.target.closest('[data-kanban-inline-remove-col]')) {
      sync();
      if (board.columns.length <= 1) {
        toast('Keep at least one column');
        return;
      }
      board.columns.splice(ci, 1);
      rerender();
    }
  });

  overlay.querySelector('[data-kanban-inline-add-col]')?.addEventListener('click', () => {
    sync();
    if (board.columns.length >= 8) {
      toast('Kanban boards are limited to 8 columns');
      return;
    }
    board.columns.push({ title: `Column ${board.columns.length + 1}`, cards: [] });
    rerender();
  });
  overlay.querySelector('[data-inline-done]')?.addEventListener('click', () => close(true));
  overlay.querySelector('[data-inline-more]')?.addEventListener('click', () => {
    close(true);
    openKanbanEditor(board);
  });

  stopInlineKeys(overlay, () => close(true));
  const onDown = (event) => {
    if (!overlay.contains(event.target)) close(true);
  };
  const offView = on('view', render);
  document.addEventListener('pointerdown', onDown, true);

  rerender();
  requestAnimationFrame(() => overlay.querySelector('input')?.focus());
}

export function openInlineMindmapEditor(map) {
  if (!map || map.type !== 'mindmap' || map.locked) {
    if (map?.locked) toast('This mind map is locked');
    return;
  }
  if (map.rotation || state.camera.zoom < 0.5) {
    openMindmapEditor(map);
    return;
  }
  closeInlineEditor(true);
  if (!Array.isArray(map.branches) || map.branches.length < 2) {
    map.branches = [
      { text: 'Branch 1', children: [] },
      { text: 'Branch 2', children: [] },
    ];
  }
  state.inlineEditId = map.id;

  const overlay = inlineOverlay('inline-mindmap-editor', 'Edit mind map');
  let changed = false;
  let closed = false;

  const build = () => {
    const zoom = state.camera.zoom;
    const layout = mindmapLayout(map);
    const box = (node, fontSize) => {
      const left = (node.x - map.x) * zoom;
      const top = (node.y - map.y) * zoom;
      return `left:${Math.round(left)}px;top:${Math.round(top)}px;width:${Math.round(Math.max(48, node.w * zoom))}px;height:${Math.round(Math.max(22, node.h * zoom))}px;font-size:${Math.max(8, fontSize * zoom)}px;`;
    };
    const center = layout.center;
    const nodeHtml = layout.nodes
      .map((node) => {
        const style = box(node, 12);
        const childrenHtml = node.children
          .map(
            (child) => `<input class="mind-inline-child" data-mind-inline-child="${node.index}:${child.index}" style="${box(child, 9.5)} border-color:${node.color}" value="${escapeHtml(child.text)}" maxlength="80" aria-label="Sub-branch">`,
          )
          .join('');
        return `<div class="mind-inline-node" style="${style}border-color:${node.color}">
            <input class="mind-inline-text" data-mind-inline-text="${node.index}" value="${escapeHtml(node.text)}" maxlength="120" aria-label="Branch ${node.index + 1}">
            <button class="mind-inline-node-action" data-mind-inline-add-child="${node.index}" title="Add sub-branch" aria-label="Add sub-branch">+</button>
            <button class="mind-inline-node-action is-remove" data-mind-inline-remove="${node.index}" title="Remove branch" aria-label="Remove branch" ${layout.nodes.length <= 2 ? 'disabled' : ''}>&times;</button>
          </div>
          ${childrenHtml}`;
      })
      .join('');

    overlay.innerHTML = `
      <div class="mind-inline-center" style="${box(center, 15)}background:${map.accent || '#4262FF'}">${'<input data-mind-inline-title maxlength="120" aria-label="Central idea" value="' + escapeHtml(map.title || '') + '">'}</div>
      ${nodeHtml}
      <div class="inline-editor-toolbar">
        <button class="btn btn-secondary btn-sm" data-mind-inline-add>+ Branch</button>
        <button class="btn btn-secondary btn-sm" data-inline-more>More</button>
        <button class="btn btn-primary btn-sm" data-inline-done>Done</button>
      </div>`;
    placeInlineOverlay(overlay, map, { minWidth: 240, minHeight: 180 });
  };

  const sync = () => {
    map.title = (overlay.querySelector('[data-mind-inline-title]')?.value || '').slice(0, 120) || 'Central idea';
    overlay.querySelectorAll('[data-mind-inline-text]').forEach((input) => {
      const branch = map.branches[Number(input.dataset.mindInlineText)];
      if (branch) {
        const value = input.value.slice(0, 120);
        if (typeof branch === 'string') map.branches[Number(input.dataset.mindInlineText)] = { text: value, children: [] };
        else branch.text = value;
      }
    });
    overlay.querySelectorAll('[data-mind-inline-child]').forEach((input) => {
      const [bi, ci] = input.dataset.mindInlineChild.split(':').map(Number);
      const branch = map.branches[bi];
      if (branch && typeof branch !== 'string' && branch.children) branch.children[ci] = input.value.slice(0, 80);
    });
    changed = true;
    invalidate();
  };

  const close = (save = true) => {
    if (closed) return;
    closed = true;
    releaseInlineEditor(close);
    if (save && changed) commit();
    state.inlineEditId = null;
    offView?.();
    document.removeEventListener('pointerdown', onDown, true);
    overlay.remove();
    invalidate();
  };
  claimInlineEditor(close);

  overlay.addEventListener('input', sync);

  overlay.addEventListener('click', (event) => {
    if (event.target.closest('[data-inline-done]')) {
      close(true);
      return;
    }
    if (event.target.closest('[data-inline-more]')) {
      close(true);
      openMindmapEditor(map);
      return;
    }
    const addChild = event.target.closest('[data-mind-inline-add-child]');
    if (addChild) {
      sync();
      const branch = map.branches[Number(addChild.dataset.mindInlineAddChild)];
      if (branch && typeof branch !== 'string') {
        branch.children = Array.isArray(branch.children) ? branch.children : [];
        if (branch.children.length >= 6) {
          toast('Each branch supports up to 6 sub-branches');
          return;
        }
        branch.children.push('');
        build();
        const inputs = overlay.querySelectorAll(`[data-mind-inline-child^="${addChild.dataset.mindInlineAddChild}:"]`);
        inputs[inputs.length - 1]?.focus();
      }
      return;
    }
    const remove = event.target.closest('[data-mind-inline-remove]');
    if (remove) {
      sync();
      if (map.branches.length <= 2) {
        toast('Keep at least two branches');
        return;
      }
      map.branches.splice(Number(remove.dataset.mindInlineRemove), 1);
      build();
      return;
    }
    const add = event.target.closest('[data-mind-inline-add]');
    if (add) {
      sync();
      if (map.branches.length >= 8) {
        toast('Mind maps are limited to 8 branches');
        return;
      }
      map.branches.push({ text: '', children: [] });
      build();
      const inputs = overlay.querySelectorAll('[data-mind-inline-text]');
      inputs[inputs.length - 1]?.focus();
    }
  });
  stopInlineKeys(overlay, () => close(true));
  const onDown = (event) => {
    if (!overlay.contains(event.target)) close(true);
  };
  const offView = on('view', () => build());
  document.addEventListener('pointerdown', onDown, true);

  build();
  requestAnimationFrame(() => overlay.querySelector('[data-mind-inline-title]')?.focus());
}

