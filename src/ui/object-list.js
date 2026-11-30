/* Accessible object list: a DOM navigation surface over canvas objects. */

import { state, setSelection, topLevelId } from '../state.js';
import { objectBounds } from '../board.js';
import { zoomToSelection } from '../camera.js';
import { openModal, closeModal } from './menus.js';
import { ic, hydrateIcons, escapeHtml } from '../lib.js';

const LABELS = {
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
};

const ICONS = {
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
};

function labelFor(obj) {
  if (obj.type === 'frame') return obj.name || 'Frame';
  if (['sticky', 'text', 'shape', 'comment'].includes(obj.type)) return obj.text || LABELS[obj.type];
  if (obj.type === 'image') return obj.name || 'Image';
  if (obj.type === 'embed') return obj.title || 'Embed';
  if (obj.type === 'table') return `${obj.rows || 0}×${obj.cols || 0} table`;
  if (obj.type === 'poll') return obj.question || 'Poll';
  if (obj.type === 'kanban') return `${obj.columns?.length || 0} column Kanban`;
  if (obj.type === 'card') return obj.title || 'Card';
  if (obj.type === 'mindmap') return obj.title || 'Mind map';
  return LABELS[obj.type] || obj.type;
}

export function openObjectList() {
  const entries = [];
  const seen = new Set();
  for (const obj of state.objects) {
    const id = topLevelId(obj.id);
    if (seen.has(id)) continue;
    seen.add(id);
    const bounds = objectBounds(obj);
    entries.push({ id, obj, bounds, label: labelFor(obj), type: LABELS[obj.type] || obj.type });
  }
  entries.sort((a, b) => {
    if (!a.bounds || !b.bounds) return 0;
    if (Math.abs(a.bounds.y - b.bounds.y) > 30) return a.bounds.y - b.bounds.y;
    return a.bounds.x - b.bounds.x;
  });

  openModal({
    title: 'Objects on this board',
    subtitle: 'Keyboard and screen-reader navigation list. Choose an item to focus it.',
    body: `<input class="search-field" data-object-filter type="search" placeholder="Filter objects…" autocomplete="off">
      <div class="object-list" data-object-list>
        ${
          entries.length
            ? entries
                .map(
                  (entry) => `<button class="object-list-row" data-object-id="${entry.id}">
                    <span class="mi">${ic(ICONS[entry.obj.type] || 'square', 14)}</span>
                    <span class="object-list-label">${escapeHtml(entry.label || entry.type)}</span>
                    <span class="object-list-type">${escapeHtml(entry.type)}</span>
                  </button>`,
                )
                .join('')
            : '<div class="search-empty">This board has no objects yet.</div>'
        }
      </div>`,
    wide: true,
    footer: `<button class="btn btn-secondary" data-close>Close</button>`,
    onMount: (root) => {
      const list = root.querySelector('[data-object-list]');
      const filter = root.querySelector('[data-object-filter]');
      const render = (query) => {
        const q = query.trim().toLowerCase();
        const matches = entries.filter(
          (entry) => !q || `${entry.label} ${entry.type}`.toLowerCase().includes(q),
        );
        list.innerHTML = matches.length
          ? matches
              .map(
                (entry) => `<button class="object-list-row" data-object-id="${entry.id}">
                  <span class="mi">${ic(ICONS[entry.obj.type] || 'square', 14)}</span>
                  <span class="object-list-label">${escapeHtml(entry.label || entry.type)}</span>
                  <span class="object-list-type">${escapeHtml(entry.type)}</span>
                </button>`,
              )
              .join('')
          : '<div class="search-empty">No matching objects.</div>';
        hydrateIcons(list);
      };
      list.addEventListener('click', (event) => {
        const row = event.target.closest('[data-object-id]');
        if (!row) return;
        closeModal();
        setSelection([row.dataset.objectId]);
        zoomToSelection({ animate: true });
      });
      filter.addEventListener('input', () => render(filter.value));
      filter.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          const first = list.querySelector('[data-object-id]');
          if (first) first.click();
        }
      });
      root.querySelector('[data-close]')?.addEventListener('click', closeModal);
      requestAnimationFrame(() => filter.focus());
    },
  });
}
