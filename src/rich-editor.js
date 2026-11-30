/* Tiptap-based rich-text editor used by the in-place canvas editor.
   Loaded lazily so the initial board UI stays small. The editor is headless:
   the floating toolbar below is built from Tiptap commands, and the canvas
   renderer keeps using the sanitised HTML stored on the object. */

import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Color, FontFamily, FontSize, TextStyle } from '@tiptap/extension-text-style';
import TextAlign from '@tiptap/extension-text-align';
import { familyFromCss } from './rich-text.js';
import { FONT_FAMILIES, fontStackFor } from './text-layout.js';
import { ic } from './lib.js';
import { INK_COLORS } from './board.js';
import { paletteMarkup } from './ui/color-palette.js';
import { closePopover, isPopoverOpen, openPopover } from './ui/menus.js';

const FAMILY_LABELS = {
  sans: 'Sans',
  serif: 'Serif',
  mono: 'Mono',
  hand: 'Handwriting',
  display: 'Display',
};
const SIZE_OPTIONS = [
  { id: 's', label: 'S', px: 12 },
  { id: 'm', label: 'M', px: 16 },
  { id: 'l', label: 'L', px: 24 },
  { id: 'xl', label: 'XL', px: 36 },
];
const STYLE_OPTIONS = [
  { id: 'body', label: 'Body' },
  { id: 'h1', label: 'H1' },
  { id: 'h2', label: 'H2' },
];
const LINE_HEIGHTS = [1, 1.15, 1.35, 1.5, 1.75, 2];

const BoardTextStyle = TextStyle.extend({
  addAttributes() {
    return {
      ...(this.parent?.() || {}),
      lineHeight: {
        default: null,
        parseHTML: (element) => element.style.lineHeight || null,
        renderHTML: (attributes) => (attributes.lineHeight
          ? { style: `line-height: ${attributes.lineHeight}` }
          : {}),
      },
    };
  },
});

export function createRichEditor({
  element,
  html = '',
  onUpdate = () => {},
  onSelection = () => {},
  onBlur = () => {},
  onKeyDown = null,
}) {
  return new Editor({
    element,
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2] },
        link: { openOnClick: false, autolink: true, linkOnPaste: true },
      }),
      BoardTextStyle,
      FontSize,
      FontFamily,
      Color,
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
    ],
    content: html || '<p></p>',
    autofocus: false,
    editorProps: {
      attributes: {
        class: 'tiptap-content',
        spellcheck: 'false',
        'aria-label': 'Edit text',
        'aria-multiline': 'true',
      },
      handleKeyDown: (_view, event) => {
        if (onKeyDown && onKeyDown(event)) return true;
        return false;
      },
    },
    onUpdate: ({ editor }) => onUpdate(editor),
    onSelectionUpdate: ({ editor }) => onSelection(editor),
    onBlur: () => onBlur(),
  });
}

function pinMark(editor, name) {
  if (!editor.isActive(name)) return;
  const type = editor.schema.marks[name];
  if (!type) return;
  const marks = editor.state.selection.$from.marks().filter((mark) => mark.type !== type);
  editor.view.dispatch(editor.state.tr.setStoredMarks([...marks, type.create()]));
}

function pinTextStyle(editor, attrs) {
  const type = editor.schema.marks.textStyle;
  if (!type) return;
  const marks = editor.state.selection.$from.marks().filter((mark) => mark.type !== type);
  editor.view.dispatch(editor.state.tr.setStoredMarks([...marks, type.create(attrs)]));
}

const formatLine = (value) => String(Math.round(Number(value) * 100) / 100);

export function createRichToolbar(editor, { onLink, defaultColor, defaults = {}, onAlign, onToggle }) {
  const bar = document.createElement('div');
  bar.className = 'rich-toolbar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Text formatting');
  bar.innerHTML = `
    <button type="button" data-rich="style" class="rich-select" data-tip="Text style" aria-label="Text style" aria-haspopup="listbox"><span data-label="style">Body</span><span class="rich-chev">${ic('chevron-down', 11)}</span></button>
    <button type="button" data-rich="size" class="rich-select" data-tip="Text size" aria-label="Text size" aria-haspopup="listbox"><span data-label="size">M</span><span class="rich-chev">${ic('chevron-down', 11)}</span></button>
    <button type="button" data-rich="family" class="rich-select" data-tip="Font family" aria-label="Font family" aria-haspopup="listbox"><span data-label="family">Sans</span><span class="rich-chev">${ic('chevron-down', 11)}</span></button>
    <button type="button" data-rich="line" class="rich-select" data-tip="Line spacing" aria-label="Line spacing" aria-haspopup="listbox"><span data-label="line">1.35</span><span class="rich-chev">${ic('chevron-down', 11)}</span></button>
    <span class="rich-sep" aria-hidden="true"></span>
    <button type="button" data-rich="bold" data-tip="Bold (Ctrl+B)" aria-label="Bold"><b>B</b></button>
    <button type="button" data-rich="italic" data-tip="Italic (Ctrl+I)" aria-label="Italic"><i>I</i></button>
    <button type="button" data-rich="underline" data-tip="Underline (Ctrl+U)" aria-label="Underline"><u>U</u></button>
    <button type="button" data-rich="strike" data-tip="Strikethrough" aria-label="Strikethrough"><s>S</s></button>
    <span class="rich-sep" aria-hidden="true"></span>
    <button type="button" data-rich="bullet" data-tip="Bulleted list" aria-label="Bulleted list">•</button>
    <button type="button" data-rich="ordered" data-tip="Numbered list" aria-label="Numbered list">1.</button>
    <span class="rich-sep" aria-hidden="true"></span>
    <button type="button" data-rich="align-left" data-tip="Align left" aria-label="Align left">${ic('align-left', 15)}</button>
    <button type="button" data-rich="align-center" data-tip="Align centre" aria-label="Align centre">${ic('align-center', 15)}</button>
    <button type="button" data-rich="align-right" data-tip="Align right" aria-label="Align right">${ic('align-right', 15)}</button>
    <span class="rich-sep" aria-hidden="true"></span>
    <button type="button" data-rich="link" data-tip="Add link (Ctrl+K)" aria-label="Add link">${ic('link-2', 15)}</button>
    <div class="rich-color-wrap">
      <button type="button" data-rich="colors" data-tip="Text colour" aria-label="Text colour" class="rich-color-btn"><span class="rich-color-swatch"></span></button>
    </div>
  `;

  const colorBtn = bar.querySelector('[data-rich="colors"]');
  const colorSwatch = bar.querySelector('.rich-color-swatch');
  const labels = {
    style: bar.querySelector('[data-label="style"]'),
    size: bar.querySelector('[data-label="size"]'),
    family: bar.querySelector('[data-label="family"]'),
    line: bar.querySelector('[data-label="line"]'),
  };
  const baseColor = () => {
    const value = typeof defaultColor === 'function' ? defaultColor() : defaultColor;
    return typeof value === 'string' && value ? value : '#1a1a1a';
  };
  const fallbackSize = () => {
    const value = Number(typeof defaults.size === 'function' ? defaults.size() : defaults.size);
    return Number.isFinite(value) && value > 0 ? value : 16;
  };
  const fallbackFamily = () => {
    const value = typeof defaults.family === 'function' ? defaults.family() : defaults.family;
    return FAMILY_LABELS[value] ? value : 'sans';
  };
  const fallbackLine = () => {
    const value = Number(typeof defaults.line === 'function' ? defaults.line() : defaults.line);
    return Number.isFinite(value) && value > 0 ? value : 1.35;
  };
  const currentSize = () => {
    const value = Number.parseFloat(editor.getAttributes('textStyle').fontSize || '');
    return Number.isFinite(value) ? value : fallbackSize();
  };
  const currentFamily = () => {
    const value = familyFromCss(editor.getAttributes('textStyle').fontFamily || '');
    return FAMILY_LABELS[value] ? value : fallbackFamily();
  };
  const currentLine = () => {
    const value = Number.parseFloat(editor.getAttributes('textStyle').lineHeight || '');
    return Number.isFinite(value) ? value : fallbackLine();
  };
  const currentStyle = () => {
    const { $from } = editor.state.selection;
    let node = $from.parent;
    if (!node.isTextblock) node = $from.nodeAfter || editor.state.doc.firstChild;
    if (node?.type?.name === 'heading') return node.attrs.level === 1 ? 'h1' : 'h2';
    return 'body';
  };
  const nearestSize = (px) => SIZE_OPTIONS.reduce((best, option) => (
    Math.abs(option.px - px) < Math.abs(best.px - px) ? option : best
  ), SIZE_OPTIONS[1]);
  const nearestLine = (value) => LINE_HEIGHTS.reduce((best, option) => (
    Math.abs(option - value) < Math.abs(best - value) ? option : best
  ), 1.35);

  const sync = () => {
    const active = {
      bold: editor.isActive('bold'),
      italic: editor.isActive('italic'),
      underline: editor.isActive('underline'),
      strike: editor.isActive('strike'),
      bullet: editor.isActive('bulletList'),
      ordered: editor.isActive('orderedList'),
      'align-left': editor.isActive({ textAlign: 'left' }),
      'align-center': editor.isActive({ textAlign: 'center' }),
      'align-right': editor.isActive({ textAlign: 'right' }),
      link: editor.isActive('link'),
    };
    for (const [name, on] of Object.entries(active)) {
      const el = bar.querySelector(`[data-rich="${name}"]`);
      if (el) el.classList.toggle('is-active', Boolean(on));
    }
    const style = currentStyle();
    if (labels.style) labels.style.textContent = STYLE_OPTIONS.find((item) => item.id === style)?.label || 'Body';
    if (labels.size) labels.size.textContent = nearestSize(currentSize()).label;
    if (labels.family) labels.family.textContent = FAMILY_LABELS[currentFamily()] || 'Sans';
    if (labels.line) labels.line.textContent = formatLine(nearestLine(currentLine()));
    const color = editor.getAttributes('textStyle').color;
    if (colorSwatch) {
      colorSwatch.style.background = typeof color === 'string' && color ? color : baseColor();
    }
  };

  const applyInline = (apply, pin) => {
    const { from } = editor.state.selection;
    const wasEmpty = editor.state.selection.empty;
    let chain = editor.chain().focus();
    if (wasEmpty) chain = chain.selectAll();
    apply(chain).run();
    if (wasEmpty) {
      editor.commands.setTextSelection(Math.min(from, Math.max(0, editor.state.doc.content.size)));
      pin?.();
    }
    sync();
  };

  const applyAlign = (value) => {
    const { from } = editor.state.selection;
    const wasEmpty = editor.state.selection.empty;
    let chain = editor.chain().focus();
    if (wasEmpty) chain = chain.selectAll();
    chain.setTextAlign(value).run();
    if (wasEmpty) editor.commands.setTextSelection(Math.min(from, Math.max(0, editor.state.doc.content.size)));
    onAlign?.(value);
    sync();
  };

  const openSelectMenu = ({ button, title, optionsHtml, onPick }) => {
    if (isPopoverOpen(button)) {
      closePopover();
      return;
    }
    button.classList.add('is-active');
    const rect = button.getBoundingClientRect();
    const panel = openPopover({
      anchor: button,
      html: `<div class="popover-title">${title}</div><div class="rich-options">${optionsHtml}</div>`,
      side: rect.top > 180 ? 'top' : 'bottom',
      align: 'center',
      className: 'popover rich-menu',
      onClose: () => button.classList.remove('is-active'),
    });
    if (!panel) return;
    panel.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    panel.querySelectorAll('[data-value]').forEach((option) => {
      option.addEventListener('click', (event) => {
        event.preventDefault();
        onPick(option.dataset.value);
        closePopover();
        sync();
      });
    });
  };

  const openStyleMenu = () => {
    const current = currentStyle();
    const html = STYLE_OPTIONS.map((option) => `
      <button type="button" class="rich-option${option.id === current ? ' is-active' : ''}" data-value="${option.id}">
        <span>${option.label}</span>
      </button>`).join('');
    openSelectMenu({
      button: bar.querySelector('[data-rich="style"]'),
      title: 'Text style',
      optionsHtml: html,
      onPick: (value) => {
        const chain = editor.chain().focus();
        if (value === 'body') chain.setParagraph().run();
        else chain.setHeading({ level: value === 'h1' ? 1 : 2 }).run();
      },
    });
  };

  const openSizeMenu = () => {
    const current = nearestSize(currentSize());
    const html = SIZE_OPTIONS.map((option) => `
      <button type="button" class="rich-option${option.id === current.id ? ' is-active' : ''}" data-value="${option.px}">
        <span>${option.label}</span><span class="rich-option-detail">${option.px} px</span>
      </button>`).join('');
    openSelectMenu({
      button: bar.querySelector('[data-rich="size"]'),
      title: 'Text size',
      optionsHtml: html,
      onPick: (value) => {
        const px = Number(value);
        applyInline(
          (chain) => chain.setFontSize(`${px}px`),
          () => pinTextStyle(editor, { fontSize: `${px}px` }),
        );
      },
    });
  };

  const openFamilyMenu = () => {
    const current = currentFamily();
    const html = FONT_FAMILIES.map((id) => {
      const stack = fontStackFor(id).replace(/"/g, '&quot;');
      return `
        <button type="button" class="rich-option${id === current ? ' is-active' : ''}" data-value="${id}">
          <span>${FAMILY_LABELS[id]}</span><span class="rich-option-preview" style="font-family:${stack}">Aa</span>
        </button>`;
    }).join('');
    openSelectMenu({
      button: bar.querySelector('[data-rich="family"]'),
      title: 'Font family',
      optionsHtml: html,
      onPick: (value) => {
        const stack = fontStackFor(value);
        applyInline(
          (chain) => chain.setFontFamily(stack),
          () => pinTextStyle(editor, { fontFamily: stack }),
        );
      },
    });
  };

  const openLineMenu = () => {
    const current = nearestLine(currentLine());
    const html = LINE_HEIGHTS.map((value) => `
      <button type="button" class="rich-option${value === current ? ' is-active' : ''}" data-value="${value}">
        <span>${formatLine(value)}</span>
      </button>`).join('');
    openSelectMenu({
      button: bar.querySelector('[data-rich="line"]'),
      title: 'Line spacing',
      optionsHtml: html,
      onPick: (value) => {
        const lineHeight = Number(value);
        applyInline(
          (chain) => chain.setMark('textStyle', { lineHeight }),
          () => pinTextStyle(editor, { lineHeight }),
        );
      },
    });
  };

  const openColorPicker = () => {
    if (isPopoverOpen(colorBtn)) {
      closePopover();
      return;
    }
    const current = editor.getAttributes('textStyle').color || baseColor();
    const rect = colorBtn.getBoundingClientRect();
    colorBtn.classList.add('is-active');
    const panel = openPopover({
      anchor: colorBtn,
      html: paletteMarkup('Text colour', INK_COLORS, current),
      side: rect.top > 150 ? 'top' : 'bottom',
      align: 'center',
      className: 'popover',
      onClose: () => colorBtn.classList.remove('is-active'),
    });
    if (!panel) return;
    panel.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    panel.querySelectorAll('[data-color]').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        const color = button.dataset.color;
        applyInline(
          (chain) => chain.setColor(color),
          () => pinTextStyle(editor, { color }),
        );
        closePopover();
      });
    });
  };

  bar.addEventListener('pointerdown', (event) => {
    // Keep the ProseMirror selection while pressing toolbar buttons.
    event.preventDefault();
    event.stopPropagation();
  });

  bar.addEventListener('click', (event) => {
    const target = event.target.closest('[data-rich]');
    if (!target) return;
    event.preventDefault();
    const name = target.dataset.rich;
    if (name === 'colors') return openColorPicker();
    if (name === 'style') return openStyleMenu();
    if (name === 'size') return openSizeMenu();
    if (name === 'family') return openFamilyMenu();
    if (name === 'line') return openLineMenu();

    const chain = editor.chain().focus();
    switch (name) {
      case 'bold':
        applyInline((c) => c.toggleBold(), () => pinMark(editor, 'bold'));
        onToggle?.('bold');
        break;
      case 'italic':
        applyInline((c) => c.toggleItalic(), () => pinMark(editor, 'italic'));
        onToggle?.('italic');
        break;
      case 'underline':
        applyInline((c) => c.toggleUnderline(), () => pinMark(editor, 'underline'));
        break;
      case 'strike':
        applyInline((c) => c.toggleStrike(), () => pinMark(editor, 'strike'));
        break;
      case 'bullet': chain.toggleBulletList().run(); sync(); break;
      case 'ordered': chain.toggleOrderedList().run(); sync(); break;
      case 'align-left': applyAlign('left'); break;
      case 'align-center': applyAlign('center'); break;
      case 'align-right': applyAlign('right'); break;
      case 'link': onLink?.(editor); break;
      default:
        break;
    }
  });

  editor.view.dom.addEventListener('keydown', (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === 'b') onToggle?.('bold');
    else if (key === 'i') onToggle?.('italic');
  }, true);
  editor.on('selectionUpdate', sync);
  editor.on('transaction', sync);
  sync();

  return bar;
}
