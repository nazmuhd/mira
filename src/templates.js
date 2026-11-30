/* Local template gallery: inserts editable native objects, not screenshots. */

import { state, setSelection } from './state.js';
import {
  addObject,
  createFrame,
  createLine,
  createShape,
  createSticky,
  createText,
  createTable,
} from './board.js';
import { getViewportSize, screenToWorld, zoomToSelection } from './camera.js';
import { commit } from './history.js';
import { openModal, closeModal } from './ui/menus.js';
import { toast } from './ui/toast.js';
import { ic, hydrateIcons, escapeHtml } from './lib.js';
import { createPoll, createKanban, createCard, createMindmap } from './widgets.js';
import { listUserTemplates, deleteUserTemplate, insertUserTemplate } from './user-templates.js';

const sticky = (x, y, text, fill = '#FFED75', w = 160, h = 160) => {
  const obj = createSticky(x + w / 2, y + h / 2, { fill });
  obj.w = w;
  obj.h = h;
  obj.x = x;
  obj.y = y;
  obj.text = text;
  obj.fontSize = 14;
  return obj;
};

const label = (x, y, text, fontSize = 20) =>
  createText(x, y, { text, fontSize, w: 240, bold: true });

const TEMPLATES = [
  {
    id: 'brainstorm',
    name: 'Brainstorm',
    description: 'Six prompts inside a frame',
    accent: '#FFED75',
    build(ox, oy) {
      const frame = createFrame(ox, oy, 820, 600, 'Brainstorm');
      addObject(frame);
      const prompts = ['Problem', 'Who', 'Why now', 'Idea 1', 'Idea 2', 'Next step'];
      const colors = ['#FFED75', '#FFD8A8', '#FFC9DE', '#BFDFFF', '#C4EFC8', '#D9C2FF'];
      prompts.forEach((text, index) => {
        const col = index % 3;
        const row = Math.floor(index / 3);
        addObject(sticky(ox + 50 + col * 240, oy + 60 + row * 240, text, colors[index], 200, 200));
      });
      return [frame];
    },
  },
  {
    id: 'kanban',
    name: 'Kanban',
    description: 'Todo / Doing / Done with cards',
    accent: '#BFDFFF',
    build(ox, oy) {
      const board = createKanban(ox + 490, oy + 290, {
        w: 900,
        h: 540,
        columns: [
          { title: 'To do', cards: [{ text: 'Define the problem' }, { text: 'Collect ideas' }] },
          { title: 'In progress', cards: [{ text: 'Draft a solution' }] },
          { title: 'Done', cards: [{ text: 'Set up the board' }] },
        ],
      });
      addObject(board);
      return [board];
    },
  },
  {
    id: 'retro',
    name: 'Retrospective',
    description: 'Went well / improve / actions',
    accent: '#C4EFC8',
    build(ox, oy) {
      const frames = [];
      const columns = [
        ['Went well', '#C4EFC8'],
        ['To improve', '#FFD8A8'],
        ['Actions', '#BFDFFF'],
      ];
      columns.forEach(([name, color], index) => {
        const frame = createFrame(ox + index * 360, oy, 340, 520, name);
        frame.fill = '#FFFFFF';
        addObject(frame);
        addObject(label(ox + index * 360 + 24, oy + 28, name, 18));
        for (let row = 0; row < 2; row += 1) {
          addObject(sticky(ox + index * 360 + 50, oy + 100 + row * 170, '', color, 240, 140));
        }
        frames.push(frame);
      });
      return frames;
    },
  },
  {
    id: 'flow',
    name: 'Flowchart',
    description: 'Start / decide / end',
    accent: '#D9C2FF',
    build(ox, oy) {
      const start = createShape('pill', ox + 40, oy + 80, 190, 90, { fill: '#C4EFC8' });
      start.text = 'Start';
      const decision = createShape('diamond', ox + 290, oy + 40, 200, 170, { fill: '#FFED75' });
      decision.text = 'Decision';
      const done = createShape('round', ox + 550, oy + 80, 190, 90, { fill: '#BFDFFF' });
      done.text = 'Done';
      addObject(start);
      addObject(decision);
      addObject(done);
      const a = createLine(ox + 230, oy + 125, ox + 290, oy + 125);
      const b = createLine(ox + 490, oy + 125, ox + 550, oy + 125);
      addObject(a);
      addObject(b);
      return [start, decision, done];
    },
  },
  {
    id: 'meeting',
    name: 'Meeting notes',
    description: 'Agenda, notes and actions',
    accent: '#FFD8A8',
    build(ox, oy) {
      const frame = createFrame(ox, oy, 820, 600, 'Meeting notes');
      frame.fill = '#FFFDF5';
      addObject(frame);
      addObject(label(ox + 40, oy + 30, 'Meeting notes', 28));
      addObject(createText(ox + 40, oy + 90, { text: 'Date:\nAttendees:', fontSize: 14, w: 320 }));
      addObject(createText(ox + 420, oy + 90, { text: 'Agenda\n1.\n2.\n3.', fontSize: 14, w: 320 }));
      for (let index = 0; index < 3; index += 1) {
        addObject(sticky(ox + 40 + index * 250, oy + 300, `Action ${index + 1}`, '#FFD8A8', 220, 180));
      }
      return [frame];
    },
  },
  {
    id: 'mindmap',
    name: 'Mind map',
    description: 'Central idea with branches',
    accent: '#D9C2FF',
    build(ox, oy) {
      const map = createMindmap(ox + 480, oy + 260, {
        w: 900,
        h: 520,
        title: 'Central idea',
        branches: ['Branch 1', 'Branch 2', 'Branch 3', 'Branch 4'],
      });
      addObject(map);
      return [map];
    },
  },
  {
    id: 'table',
    name: 'Table',
    description: 'Editable grid of text cells',
    accent: '#C4EFC8',
    build(ox, oy) {
      const table = createTable(ox + 400, oy + 230, 4, 4, { w: 760, h: 440 });
      addObject(table);
      return [table];
    },
  },
  {
    id: 'poll',
    name: 'Poll',
    description: 'Question with options',
    accent: '#FFC9DE',
    build(ox, oy) {
      const poll = createPoll(ox + 320, oy + 240, {
        w: 620,
        h: 460,
        question: 'What should we build next?',
        options: ['Option A', 'Option B', 'Option C'],
      });
      addObject(poll);
      return [poll];
    },
  },
  {
    id: 'cards',
    name: 'Cards',
    description: 'Three editable task cards',
    accent: '#FFD8A8',
    build(ox, oy) {
      const cards = [
        createCard(ox + 200, oy + 180, {
          title: 'Research',
          body: 'Collect customer signals and constraints.',
          checklist: [{ text: 'Interview users', done: true }, { text: 'Summarise findings', done: false }],
          accent: '#4262FF',
        }),
        createCard(ox + 560, oy + 180, {
          title: 'Design',
          body: 'Sketch the flow and write the first draft.',
          checklist: [{ text: 'Wireframe', done: false }, { text: 'Review copy', done: false }],
          accent: '#F97316',
        }),
        createCard(ox + 920, oy + 180, {
          title: 'Ship',
          body: 'Prepare release notes and announce.',
          checklist: [{ text: 'QA pass', done: false }, { text: 'Publish', done: false }],
          accent: '#14B8A6',
        }),
      ];
      cards.forEach((card) => addObject(card));
      return cards;
    },
  },
];

export function openTemplateGallery() {
  const custom = listUserTemplates();
  const body = `
    <div class="template-grid">
      ${TEMPLATES.map(
        (template) => `
        <button class="template-card" data-template="${template.id}">
          <span class="template-preview" style="--accent:${template.accent}">
            <i></i><i></i><i></i><i></i><i></i><i></i>
          </span>
          <span class="template-name">${escapeHtml(template.name)}</span>
          <span class="template-desc">${escapeHtml(template.description)}</span>
        </button>`,
      ).join('')}
    </div>
    ${
      custom.length
        ? `<div class="appearance-label" style="margin-top:18px">My templates</div>
          <div class="template-grid">
            ${custom
              .map(
                (template) => `<div class="template-card user-template-card">
                  <button class="template-card-main" data-user-template="${template.id}">
                    <span class="template-preview" style="--accent:#D9C2FF">
                      <i></i><i></i><i></i><i></i><i></i><i></i>
                    </span>
                    <span class="template-name">${escapeHtml(template.name)}</span>
                    <span class="template-desc">${new Date(template.createdAt).toLocaleDateString()}</span>
                  </button>
                  <button class="icon-btn template-delete" data-user-template-delete="${template.id}" title="Delete template" aria-label="Delete template">×</button>
                </div>`,
              )
              .join('')}
          </div>`
        : ''
    }`;
  openModal({
    title: 'Templates',
    subtitle: 'Start with a structure. Everything inserted is editable.',
    wide: true,
    body,
    footer: `<button class="btn btn-secondary" data-close>Cancel</button>`,
    onMount: (root) => {
      hydrateIcons(root);
      root.querySelectorAll('[data-template]').forEach((button) => {
        button.addEventListener('click', () => {
          closeModal();
          insertTemplate(button.dataset.template);
        });
      });
      root.querySelectorAll('[data-user-template]').forEach((button) => {
        button.addEventListener('click', () => {
          closeModal();
          insertUserTemplate(button.dataset.userTemplate);
        });
      });
      root.querySelectorAll('[data-user-template-delete]').forEach((button) => {
        button.addEventListener('click', () => {
          deleteUserTemplate(button.dataset.userTemplateDelete);
          closeModal();
          openTemplateGallery();
        });
      });
      root.querySelector('[data-close]')?.addEventListener('click', closeModal);
    },
  });
}

export function insertTemplate(id) {
  const template = TEMPLATES.find((item) => item.id === id);
  if (!template) return;
  const vp = getViewportSize();
  const center = screenToWorld(vp.w / 2, vp.h / 2);
  const existing = state.objects.length > 0;
  const width = template.id === 'journey' ? 1200 : template.id === 'kanban' ? 980 : 820;
  const ox = center.x - width / 2 + (existing ? 40 : 0);
  const oy = center.y - 300 + (existing ? 40 : 0);
  const primary = template.build(ox, oy);
  if (!primary.length) {
    toast('Template could not be inserted', { type: 'error' });
    return;
  }
  setSelection(primary.map((obj) => obj.id));
  commit();
  zoomToSelection({ animate: true });
  toast(`${template.name} template added`, { type: 'success' });
}
