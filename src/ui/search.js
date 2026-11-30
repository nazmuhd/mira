/* In-board text search. */

import { state, getObject, setSelection } from '../state.js';
import { findGroup } from '../groups.js';
import { zoomToSelection } from '../camera.js';
import { openModal, closeModal } from './menus.js';
import { ic, hydrateIcons, escapeHtml } from '../lib.js';
import { openBoardById, searchAllBoards } from '../boards.js';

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

export function openSearch() {
  const body = `
    <input class="search-field" id="searchField" type="search" placeholder="Search notes, text, frames…" autocomplete="off" spellcheck="false">
    <label class="appearance-check" style="margin:8px 0 10px">
      <input type="checkbox" data-search-all>
      <span>Search all boards</span>
    </label>
    <div class="search-results" id="searchResults"></div>`;
  openModal({
    title: 'Search',
    subtitle: 'Find anything on this board, or search every local board.',
    body,
    footer: `<button class="btn btn-secondary" data-close>Close</button>`,
    onMount: (root) => {
      const input = root.querySelector('#searchField');
      const results = root.querySelector('#searchResults');
      const allToggle = root.querySelector('[data-search-all]');
      let entries = [];
      let allEntries = [];
      let searchAll = false;
      let searchTimer = 0;

      const render = (query) => {
        const q = query.trim().toLowerCase();
        const source = searchAll ? allEntries : entries;
        const matches = source
          .filter((entry) => !q || entry.search.includes(q))
          .slice(0, 30);
        if (!matches.length) {
          results.innerHTML = `<div class="search-empty">${
            searchAll
              ? 'No matches across your boards.'
              : q
                ? 'No matches found.'
                : 'No objects on this board yet.'
          }</div>`;
          return;
        }
        results.innerHTML = matches
          .map(
            (entry) => `
            <button class="search-result" data-result-id="${entry.id}" data-board-id="${entry.boardId || ''}">
              <span class="mi">${ic(entry.icon, 14)}</span>
              <span class="search-result-text">${escapeHtml(entry.label)}</span>
              <span class="search-result-sub">${escapeHtml(
                entry.boardName ? `${entry.boardName} · ${entry.type}` : entry.type,
              )}</span>
            </button>`,
          )
          .join('');
        hydrateIcons(results);
      };

      const refreshAll = (query) => {
        clearTimeout(searchTimer);
        results.innerHTML = '<div class="search-empty">Searching boards…</div>';
        searchTimer = setTimeout(async () => {
          try {
            const found = await searchAllBoards(query);
            allEntries = found.map((entry) => ({
              id: entry.objectId,
              boardId: entry.boardId,
              boardName: entry.boardName,
              label: entry.label,
              type: TYPE_LABEL[entry.type] || entry.type,
              icon: TYPE_ICON[entry.type] || 'square',
              search: `${entry.label} ${TYPE_LABEL[entry.type] || entry.type}`.toLowerCase(),
            }));
          } catch {
            allEntries = [];
          }
          if (searchAll) render(query);
        }, 120);
      };

      const choose = async (id, boardId) => {
        closeModal();
        if (boardId) {
          await openBoardById(boardId);
          await new Promise((resolve) => requestAnimationFrame(() => resolve()));
        }
        const group = findGroup(id);
        const obj = getObject(id);
        if (group) {
          state.groupScope = group.parentId || null;
          setSelection([id]);
        } else if (obj) {
          state.groupScope = obj.groupId || null;
          setSelection([id]);
        }
        zoomToSelection({ animate: true });
      };

      entries = [
        ...state.groups.map((group) => ({
          id: group.id,
          label: group.name || 'Group',
          type: TYPE_LABEL.group,
          icon: TYPE_ICON.group,
          search: (group.name || 'group').toLowerCase(),
        })),
        ...state.objects.map((obj) => {
          const label =
            obj.type === 'frame'
              ? obj.name || 'Frame'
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
          return {
            id: obj.id,
            label,
            type: TYPE_LABEL[obj.type] || obj.type,
            icon: TYPE_ICON[obj.type] || 'square',
            search: `${label} ${TYPE_LABEL[obj.type] || obj.type} ${(obj.tags || []).join(' ')}`.toLowerCase(),
          };
        }),
      ];

      results.addEventListener('click', (event) => {
        const button = event.target.closest('[data-result-id]');
        if (button) choose(button.dataset.resultId, button.dataset.boardId || '');
      });
      input.addEventListener('input', () => {
        if (searchAll) refreshAll(input.value);
        else render(input.value);
      });
      input.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        const first = results.querySelector('[data-result-id]');
        if (first) choose(first.dataset.resultId, first.dataset.boardId || '');
      });
      allToggle?.addEventListener('change', () => {
        searchAll = allToggle.checked;
        if (searchAll) refreshAll(input.value);
        else {
          clearTimeout(searchTimer);
          render(input.value);
        }
      });
      render('');
      requestAnimationFrame(() => input.focus());
      root.querySelector('[data-close]')?.addEventListener('click', closeModal);
    },
  });
}





