/* In-place text editing. A single overlay textarea is positioned over the
   canvas object and scaled with the camera, so editing feels native at any
   zoom level. */

import { state, getObject } from './state.js';
import { worldToScreen } from './camera.js';
import { frameLabelRect, localBounds, objectCenter, removeIds, resolveTextColor } from './board.js';
import { commit } from './history.js';
import { emit, on, escapeHtml } from './lib.js';
import { plainTextToHtml, sanitizeRichHtml, richHtmlHasFormatting, familyFromCss, normalizeLink } from './rich-text.js';
import { fontStackFor } from './text-layout.js';
import { openModal, closeModal, closePopover } from './ui/menus.js';
import { normalizeColor } from './ui/color-palette.js';

let editing = null;
let editToken = 0;
let richModulePromise = null;

function loadRichEditor() {
  if (!richModulePromise) {
    richModulePromise = import('./rich-editor.js').catch((error) => {
      richModulePromise = null;
      throw error;
    });
  }
  return richModulePromise;
}

export function initEditing() {
  window.addEventListener('resize', () => reposition());
  document.addEventListener('scroll', () => reposition(), true);
  on('view', reposition);
  const prefetch = () => loadRichEditor().catch(() => {});
  if (typeof requestIdleCallback === 'function') requestIdleCallback(prefetch, { timeout: 1200 });
  else setTimeout(prefetch, 800);
  window.addEventListener('pointerdown', prefetch, { once: true, capture: true, passive: true });
}

export function isEditing() {
  return Boolean(editing);
}

export function editingId() {
  return editing?.id ?? null;
}

export function isTextual(obj) {
  return Boolean(obj && (obj.type === 'sticky' || obj.type === 'text' || obj.type === 'shape' || obj.type === 'frame'));
}

export async function startEditing(id, { selectAll = true } = {}) {
  const obj = getObject(id);
  if (!isTextual(obj) || obj.locked) return false;
  if (editing && editing.id === id) return true;
  const token = ++editToken;
  let module = null;
  if (obj.type !== 'frame') {
    try {
      module = await loadRichEditor();
    } catch (error) {
      console.warn('[editor] rich-text editor failed to load', error);
      return false;
    }
  }
  if (token !== editToken) return false;
  if (editing) commitEditing();

  state.editingId = id;
  emit('editing');

  if (obj.type === 'frame') {
    editing = createFrameEditor(obj);
  } else {
    editing = createTextEditor(obj, selectAll, module);
  }

  positionEditor();
  requestAnimationFrame(() => {
    if (!editing) return;
    if (editing.editor) {
      editing.editor.commands.focus();
      if (selectAll) editing.editor.commands.selectAll();
    } else {
      editing.el.focus({ preventScroll: true });
      if (selectAll) selectAllContent(editing.el);
    }
    autoSize(editing);
    positionRichToolbar(editing);
  });
  return true;
}

function selectAllContent(el) {
  if (typeof el.setSelectionRange === 'function') {
    el.setSelectionRange(0, el.value.length);
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(el);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function applyBaseMarks(html, bold, italic) {
  if (!html || (!bold && !italic)) return html;
  const root = document.createElement('div');
  root.innerHTML = html;
  const blocks = [...root.querySelectorAll('p,h1,h2,h3')];
  const targets = blocks.length ? blocks : [root];
  for (const block of targets) {
    if (!block.textContent && !block.querySelector('br')) continue;
    let inner = block.innerHTML;
    if (italic) inner = `<em>${inner}</em>`;
    if (bold) inner = `<strong>${inner}</strong>`;
    block.innerHTML = inner;
  }
  return root.innerHTML;
}

function createTextEditor(obj, selectAll, module) {
  const el = document.createElement('div');
  el.className = 'inline-editor';
  el.spellcheck = false;
  el.dataset.editingType = obj.type;
  document.getElementById('editorLayer').appendChild(el);

  const entry = { id: obj.id, el, type: obj.type, obj, richBar: null, editor: null, suspended: false, edited: false, boldTouched: false, italicTouched: false };

  entry.editor = module.createRichEditor({
    element: el,
    html: applyBaseMarks(
      obj.rich || plainTextToHtml(obj.text || ''),
      Boolean(obj.bold),
      Boolean(obj.italic),
    ),
    onUpdate: () => {
      entry.edited = true;
      autoSize(entry);
      positionRichToolbar(entry);
    },
    onSelection: () => positionRichToolbar(entry),
    onBlur: () => {
      if (editing === entry && !entry.suspended) commitEditing();
    },
    onKeyDown: (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        commitEditing();
        return true;
      }
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        commitEditing();
        return true;
      }
      if ((event.metaKey || event.ctrlKey) && (event.key === 'k' || event.key === 'K')) {
        event.preventDefault();
        openLinkDialog(entry);
        return true;
      }
      return false;
    },
  });

  entry.richBar = module.createRichToolbar(entry.editor, {
    onLink: () => openLinkDialog(entry),
    defaultColor: () => resolveTextColor(obj, state.settings.theme === 'dark'),
    defaults: {
      size: () => obj.fontSize || 16,
      family: () => obj.fontFamily || 'sans',
      line: () => obj.lineHeight || 1.35,
    },
    onAlign: (value) => { obj.align = value; },
    onToggle: (name) => {
      if (name === 'bold') entry.boldTouched = true;
      else if (name === 'italic') entry.italicTouched = true;
    },
  });
  document.getElementById('editorLayer').appendChild(entry.richBar);

  el.addEventListener('pointerdown', (event) => event.stopPropagation());
  return entry;
}

function openLinkDialog(entry) {
  if (!entry?.editor) return;
  entry.suspended = true;
  const restore = () => {
    entry.suspended = false;
    entry.editor?.commands.focus();
  };
  const current = entry.editor.getAttributes('link').href || '';

  openModal({
    title: 'Add link',
    subtitle: 'Link the selected text to an https, http, mailto or tel address.',
    body: `
      <label class="embed-field">URL
        <input class="search-field" data-link-url value="${escapeHtml(current)}" placeholder="https://example.com" autocomplete="off">
      </label>
      <div class="comment-meta" data-link-error style="color:#e5484d;min-height:16px"></div>`,
    footer: `
      <button class="btn btn-secondary" data-link-remove>Remove link</button>
      <button class="btn btn-secondary" data-link-cancel>Cancel</button>
      <button class="btn btn-primary" data-link-add>Add link</button>`,
    onClose: restore,
    onMount: (root) => {
      const input = root.querySelector('[data-link-url]');
      const error = root.querySelector('[data-link-error]');
      const add = () => {
        const url = normalizeLink(input.value);
        if (!url) {
          error.textContent = 'Use an https://, http://, mailto: or tel: address.';
          input.focus();
          return;
        }
        closeModal();
        entry.editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
        autoSize(entry);
        positionRichToolbar(entry);
      };
      root.querySelector('[data-link-cancel]')?.addEventListener('click', closeModal);
      root.querySelector('[data-link-remove]')?.addEventListener('click', () => {
        closeModal();
        entry.editor.chain().focus().extendMarkRange('link').unsetLink().run();
        autoSize(entry);
        positionRichToolbar(entry);
      });
      root.querySelector('[data-link-add]')?.addEventListener('click', add);
      input?.addEventListener('keydown', (event) => {
        event.stopPropagation();
        if (event.key === 'Enter') {
          event.preventDefault();
          add();
        }
      });
      requestAnimationFrame(() => input?.focus());
    },
  });
}

function createFrameEditor(frame) {
  const el = document.createElement('input');
  el.type = 'text';
  el.className = 'inline-editor';
  el.value = frame.name || 'Frame';
  el.spellcheck = false;
  el.setAttribute('aria-label', 'Frame name');
  el.maxLength = 60;
  el.style.background = '#fff';
  el.style.borderRadius = '4px';
  el.style.boxShadow = '0 0 0 2px #4262FF';
  el.style.fontWeight = '600';
  document.getElementById('editorLayer').appendChild(el);

  const entry = { id: frame.id, el, type: 'frame', obj: frame };
  el.addEventListener('blur', () => {
    if (editing === entry) commitEditing();
  });
  el.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Escape' || event.key === 'Enter') {
      event.preventDefault();
      commitEditing();
    }
  });
  el.addEventListener('pointerdown', (event) => event.stopPropagation());
  return entry;
}

function positionEditor() {
  if (!editing) return;
  const { obj, el, type } = editing;
  if (!obj || !getObject(obj.id)) return;
  const zoom = state.camera.zoom;

  if (type === 'frame') {
    const rect = frameLabelRect(obj);
    const p = worldToScreen(rect.x, rect.y);
    el.style.left = `${p.x}px`;
    el.style.top = `${p.y}px`;
    el.style.width = `${Math.max(60, rect.w * zoom)}px`;
    el.style.height = `${Math.max(18, rect.h * zoom)}px`;
    el.style.fontSize = `${Math.max(8, 12 * zoom)}px`;
    el.style.lineHeight = `${Math.max(18, rect.h * zoom)}px`;
    el.style.padding = `0 ${Math.max(4, 8 * zoom)}px`;
    return;
  }

  let padX = 16;
  let padY = 16;
  if (type === 'text') {
    padX = 6;
    padY = 6;
  } else if (type === 'shape') {
    padX = 18;
    padY = 12;
  }

  const box = localBounds(obj);
  const objCenter = objectCenter(obj);
  const center = worldToScreen(objCenter.x, objCenter.y);
  const width = Math.max(24, box.w * zoom);
  const height = Math.max(20, box.h * zoom);

  el.style.boxSizing = 'border-box';
  el.style.left = `${center.x - width / 2}px`;
  el.style.top = `${center.y - height / 2}px`;
  el.style.width = `${width}px`;
  el.style.fontSize = `${Math.max(6, (obj.fontSize || 16) * zoom)}px`;
  el.style.lineHeight = String(obj.lineHeight || 1.35);
  el.style.fontFamily = fontStackFor(obj.fontFamily || 'sans');
  el.style.padding = `${padY * zoom}px ${padX * zoom}px`;
  el.style.margin = '0';
  el.style.fontWeight = obj.bold ? '600' : '400';
  el.style.fontStyle = obj.italic ? 'italic' : 'normal';
  el.style.textAlign = obj.align || (type === 'text' ? 'left' : 'center');
  el.style.color = resolveTextColor(obj, state.settings.theme === 'dark');
  el.style.height = `${height}px`;
  el.style.minHeight = `${height}px`;
  el.style.overflowY = 'hidden';
  el.style.transformOrigin = 'center center';
  el.style.transform = obj.rotation ? `rotate(${obj.rotation}deg)` : '';

  autoSize(editing);
  positionRichToolbar(editing);
}

function positionRichToolbar(entry) {
  if (!entry?.richBar) return;
  const rect = entry.el.getBoundingClientRect();
  const barW = entry.richBar.offsetWidth || 320;
  const barH = entry.richBar.offsetHeight || 40;
  const left = Math.min(
    window.innerWidth - barW - 8,
    Math.max(8, rect.left + rect.width / 2 - barW / 2),
  );
  const top = rect.top - barH - 8 >= 8 ? rect.top - barH - 8 : rect.bottom + 8;
  entry.richBar.style.left = `${Math.round(left)}px`;
  entry.richBar.style.top = `${Math.round(Math.min(top, window.innerHeight - barH - 8))}px`;
}

function autoSize(entry) {
  if (!entry) return;
  const { el, type, obj } = entry;
  if (type === 'frame') return;
  const zoom = state.camera.zoom;
  const box = localBounds(obj);
  const boxH = Math.max(20, box.h * zoom);

  // Tiptap's ProseMirror child reports its true layout height. scrollHeight
  // cannot be used because the outer editor has a fixed min-height, so it
  // clamps to the box and makes centred text look top-aligned.
  const child = el.firstElementChild;
  const measuredContent = child ? child.getBoundingClientRect().height : 0;

  if (type === 'text') {
    const padY = 6;
    el.style.height = 'auto';
    const contentHeight = measuredContent || el.scrollHeight;
    el.style.height = `${Math.max(boxH, contentHeight + padY * zoom * 2)}px`;
    return;
  }

  const padX = type === 'shape' ? 18 : 16;
  const padY = type === 'shape' ? 12 : 16;
  el.style.height = `${boxH}px`;
  el.style.paddingLeft = `${padX * zoom}px`;
  el.style.paddingRight = `${padX * zoom}px`;
  el.style.paddingTop = `${padY * zoom}px`;
  el.style.paddingBottom = `${padY * zoom}px`;

  const contentHeight = measuredContent || Math.max(0, el.scrollHeight - padY * zoom * 2);
  const top = Math.max(padY * zoom, (boxH - contentHeight) / 2);
  el.style.paddingTop = `${top}px`;
}

export function reposition() {
  if (!editing) return;
  positionEditor();
}

const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** Return formatting values that apply uniformly to every visible run. */
function uniformRichTextStyles(html) {
  const result = { color: null, fontSize: null, fontFamily: null, lineHeight: null, align: null, bold: null, italic: null };
  if (!html) return result;
  const root = document.createElement('div');
  root.innerHTML = html;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const values = { color: null, fontSize: null, fontFamily: null, lineHeight: null };
  const missing = { color: false, fontSize: false, fontFamily: false, lineHeight: false };
  const mixed = { color: false, fontSize: false, fontFamily: false, lineHeight: false };
  let seen = false;
  let boldAll = true;
  let boldAny = false;
  let italicAll = true;
  let italicAny = false;
  const hasAncestor = (node, tags) => {
    let el = node.parentElement;
    while (el && el !== root) {
      if (tags.has(el.tagName)) return true;
      el = el.parentElement;
    }
    return false;
  };
  let node = walker.nextNode();
  while (node) {
    if (node.nodeValue?.trim()) {
      seen = true;
      const bold = hasAncestor(node, new Set(['B', 'STRONG']));
      const italic = hasAncestor(node, new Set(['I', 'EM']));
      if (bold) boldAny = true; else boldAll = false;
      if (italic) italicAny = true; else italicAll = false;
      const found = { color: '', fontSize: '', fontFamily: '', lineHeight: '' };
      let el = node.parentElement;
      while (el && el !== root) {
        if (!found.color && el.style?.color) found.color = el.style.color;
        if (!found.fontSize && el.style?.fontSize) found.fontSize = el.style.fontSize;
        if (!found.fontFamily && el.style?.fontFamily) found.fontFamily = el.style.fontFamily;
        if (!found.lineHeight && el.style?.lineHeight) found.lineHeight = el.style.lineHeight;
        el = el.parentElement;
      }
      if (!found.color) missing.color = true;
      else {
        const color = normalizeColor(found.color);
        if (!HEX_COLOR.test(color)) missing.color = true;
        else if (values.color && values.color !== color) mixed.color = true;
        else values.color = color;
      }
      if (!found.fontSize) missing.fontSize = true;
      else {
        const size = Number.parseFloat(found.fontSize);
        if (!Number.isFinite(size) || size < 6 || size > 400) missing.fontSize = true;
        else if (values.fontSize && values.fontSize !== size) mixed.fontSize = true;
        else values.fontSize = size;
      }
      if (!found.fontFamily) missing.fontFamily = true;
      else {
        const family = familyFromCss(found.fontFamily);
        if (!family) missing.fontFamily = true;
        else if (values.fontFamily && values.fontFamily !== family) mixed.fontFamily = true;
        else values.fontFamily = family;
      }
      if (!found.lineHeight) missing.lineHeight = true;
      else {
        const lineHeight = Number.parseFloat(found.lineHeight);
        if (!Number.isFinite(lineHeight) || lineHeight < 0.8 || lineHeight > 4) missing.lineHeight = true;
        else if (values.lineHeight && values.lineHeight !== lineHeight) mixed.lineHeight = true;
        else values.lineHeight = lineHeight;
      }
    }
    node = walker.nextNode();
  }
  if (!seen) return result;
  for (const key of Object.keys(values)) {
    if (!missing[key] && !mixed[key]) result[key] = values[key];
  }
  if (!boldAny) result.bold = false;
  else if (boldAll) result.bold = true;
  if (!italicAny) result.italic = false;
  else if (italicAll) result.italic = true;

  const blocks = [...root.querySelectorAll('p,h1,h2,h3,li')].filter((block) => block.textContent.trim());
  if (blocks.length) {
    let align = null;
    for (const block of blocks) {
      const value = block.style?.textAlign;
      if (!value) {
        align = null;
        break;
      }
      if (align && align !== value) {
        align = null;
        break;
      }
      align = value;
    }
    if (align && ['left', 'center', 'right'].includes(align)) result.align = align;
  }
  return result;
}

export function commitEditing() {
  if (!editing) return;
  const entry = editing;
  editing = null;
  state.editingId = null;
  closePopover();
  const obj = getObject(entry.id);
  const isFrame = entry.type === 'frame';
  const rawValue = isFrame
    ? entry.el.value
    : entry.editor
      ? entry.editor.getText({ blockSeparator: '\n' })
      : (entry.el.innerText ?? entry.el.textContent ?? '');
  const value = String(rawValue ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/\n+$/, '');
  const html = isFrame ? '' : (entry.editor ? entry.editor.getHTML() : entry.el.innerHTML);
  const sanitized = isFrame ? '' : sanitizeRichHtml(html);
  const rich = isFrame ? '' : (richHtmlHasFormatting(sanitized) ? sanitized : '');
  const uniform = !isFrame && sanitized ? uniformRichTextStyles(sanitized) : null;
  entry.editor?.destroy();
  entry.editor = null;
  entry.el.remove();
  entry.richBar?.remove();

  let removed = false;
  let changed = false;
  if (obj) {
    if (isFrame) {
      const name = value.trim() || 'Frame';
      changed = name !== (obj.name || 'Frame');
      obj.name = name;
    } else {
      changed = Boolean(entry.edited) || value !== (obj.text || '') || rich !== (obj.rich || '');
      obj.text = value;
      obj.rich = rich;
      if (uniform) {
        if (uniform.color) {
          if (obj.type === 'shape' || obj.type === 'sticky') {
            obj.textColor = uniform.color;
            obj.textColorCustom = true;
          } else if (obj.type === 'text') {
            obj.color = uniform.color;
            obj.colorCustom = true;
          }
        }
        if (uniform.fontSize) obj.fontSize = uniform.fontSize;
        if (uniform.fontFamily) obj.fontFamily = uniform.fontFamily;
        if (uniform.lineHeight) obj.lineHeight = uniform.lineHeight;
        if (uniform.align) obj.align = uniform.align;
        if (uniform.bold !== null && entry.boldTouched) obj.bold = uniform.bold;
        if (uniform.italic !== null && entry.italicTouched) obj.italic = uniform.italic;
      }
      if (obj.type === 'text' && !value.trim()) {
        removeIds([obj.id]);
        removed = true;
        changed = true;
      }
    }
  }

  emit('editing');
  if (changed) commit();
  if (removed) emit('selection');
}
