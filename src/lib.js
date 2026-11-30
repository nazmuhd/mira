import {
  createElement,
  MousePointer2,
  Hand,
  StickyNote,
  Shapes,
  Type,
  PenTool,
  Eraser,
  Link2,
  Frame,
  ImagePlus,
  Undo2,
  Redo2,
  Minus,
  Plus,
  Maximize2,
  Palette,
  Bold,
  Italic,
  AlignLeft,
  AlignCenter,
  AlignRight,
  Copy,
  Trash2,
  MoreHorizontal,
  ChevronDown,
  Star,
  Share2,
  Download,
  Upload,
  Pencil,
  CircleHelp,
  Keyboard,
  X,
  FileJson,
  FileImage,
  ClipboardCopy,
  ClipboardPaste,
  Sun,
  Moon,
  Scissors,
  Grid3x3,
  Check,
  Square,
  SquareRoundCorner,
  Circle,
  Triangle,
  Diamond,
  ArrowUpRight,
  LineSquiggle,
  BringToFront,
  SendToBack,
  Layers,
  Image,
  TextCursorInput,
  Info,
  FolderOpen,
  MousePointerClick,
  PlusCircle,
  Spline,
  LockOpen,
  RefreshCcw,
  Scan,
  Lock,
  LassoSelect,
  AlignStartVertical,
  AlignCenterVertical,
  AlignEndVertical,
  AlignHorizontalJustifyStart,
  AlignHorizontalJustifyCenter,
  AlignHorizontalJustifyEnd,
  BetweenHorizontalStart,
  BetweenVerticalStart,
  Pentagon,
  Hexagon,
  Octagon,
  MessageSquare,
  Cylinder,
  Cloud,
  Plus as PlusShape,
  ChevronRight,
  Braces,
  File,
  Pill,
  Crop,
  Play,
  ChevronLeft,
  Minimize2,
  Search,
  Map as MapIcon,
  Eye,
  EyeOff,
  LayoutTemplate,
  MessageCircle,
  Timer,
  Smile,
  Sticker,
  Table,
  Vote,
  Megaphone,
} from 'lucide';

const ICONS = {
  'mouse-pointer-2': MousePointer2,
  hand: Hand,
  'sticky-note': StickyNote,
  shapes: Shapes,
  type: Type,
  'pen-tool': PenTool,
  eraser: Eraser,
  'link-2': Link2,
  frame: Frame,
  scan: Scan,
  'image-plus': ImagePlus,
  image: Image,
  'undo-2': Undo2,
  'redo-2': Redo2,
  minus: Minus,
  plus: Plus,
  'maximize-2': Maximize2,
  palette: Palette,
  bold: Bold,
  italic: Italic,
  'align-left': AlignLeft,
  'align-center': AlignCenter,
  'align-right': AlignRight,
  copy: Copy,
  'trash-2': Trash2,
  'more-horizontal': MoreHorizontal,
  'chevron-down': ChevronDown,
  star: Star,
  'share-2': Share2,
  download: Download,
  upload: Upload,
  pencil: Pencil,
  'circle-help': CircleHelp,
  keyboard: Keyboard,
  x: X,
  'file-json': FileJson,
  'file-image': FileImage,
  'clipboard-copy': ClipboardCopy,
  'clipboard-paste': ClipboardPaste,
  scissors: Scissors,
  'grid-3x3': Grid3x3,
  check: Check,
  square: Square,
  'square-round': SquareRoundCorner,
  circle: Circle,
  triangle: Triangle,
  diamond: Diamond,
  'arrow-up-right': ArrowUpRight,
  line: LineSquiggle,
  'bring-to-front': BringToFront,
  'send-to-back': SendToBack,
  layers: Layers,
  'text-cursor-input': TextCursorInput,
  info: Info,
  'folder-open': FolderOpen,
  'mouse-pointer-click': MousePointerClick,
  'plus-circle': PlusCircle,
  spline: Spline,
  unlock: LockOpen,
  lock: Lock,
  refresh: RefreshCcw,
  lasso: LassoSelect,
  'align-left-edge': AlignStartVertical,
  'align-center-edge': AlignCenterVertical,
  'align-right-edge': AlignEndVertical,
  'align-top-edge': AlignHorizontalJustifyStart,
  'align-middle-edge': AlignHorizontalJustifyCenter,
  'align-bottom-edge': AlignHorizontalJustifyEnd,
  'distribute-h': BetweenHorizontalStart,
  'distribute-v': BetweenVerticalStart,
  'ok': Check,
  star: Star,
  pentagon: Pentagon,
  hexagon: Hexagon,
  octagon: Octagon,
  speech: MessageSquare,
  cylinder: Cylinder,
  cloud: Cloud,
  cross: PlusShape,
  chevron: ChevronRight,
  brace: Braces,
  document: File,
  pill: Pill,
  crop: Crop,
  play: Play,
  'chevron-left': ChevronLeft,
  'chevron-right': ChevronRight,
  sun: Sun,
  moon: Moon,
  minimize: Minimize2,
  search: Search,
  map: MapIcon,
  eye: Eye,
  'eye-off': EyeOff,
  'layout-template': LayoutTemplate,
  comment: MessageCircle,
  timer: Timer,
  smile: Smile,
  sticker: Sticker,
  table: Table,
  vote: Vote,
  embed: Megaphone,
};

const svgCache = new Map();

/**
 * Render a lucide icon to an SVG string. Cached by name/size/class.
 */
export function ic(name, size = 18, className = '') {
  const key = `${name}|${size}|${className}`;
  const cached = svgCache.get(key);
  if (cached) return cached;
  const node = ICONS[name];
  if (!node) {
    console.warn(`[icons] unknown icon: ${name}`);
    return '';
  }
  const el = createElement(node, {
    width: size,
    height: size,
    class: className,
    'stroke-width': 1.8,
    'aria-hidden': 'true',
  });
  const html = el.outerHTML;
  svgCache.set(key, html);
  return html;
}

/** Replace all <span data-icon="..."> placeholders inside root. */
export function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((el) => {
    const name = el.getAttribute('data-icon');
    const size = Number(el.getAttribute('data-size')) || 18;
    const cls = el.getAttribute('data-icon-class') || '';
    el.innerHTML = ic(name, size, cls);
    el.removeAttribute('data-icon');
    el.removeAttribute('data-size');
    el.removeAttribute('data-icon-class');
  });
}

/* -------------------------------------------------------------------------- */
/* Tiny event bus                                                             */
/* -------------------------------------------------------------------------- */

const bus = new EventTarget();

export function emit(type, detail) {
  bus.dispatchEvent(new CustomEvent(type, { detail }));
}

export function on(type, fn) {
  bus.addEventListener(type, fn);
  return () => bus.removeEventListener(type, fn);
}

/* -------------------------------------------------------------------------- */
/* Utilities                                                                  */
/* -------------------------------------------------------------------------- */

export const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

export const lerp = (a, b, t) => a + (b - a) * t;

export function debounce(fn, wait = 200) {
  let timer = 0;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
  wrapped.cancel = () => clearTimeout(timer);
  wrapped.flush = (...args) => {
    clearTimeout(timer);
    fn(...args);
  };
  return wrapped;
}

export function deepClone(value) {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      /* fall through */
    }
  }
  return JSON.parse(JSON.stringify(value));
}

export function isEditableTarget(target = document.activeElement) {
  if (!target) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable === true;
}

export function hasModal() {
  return Boolean(document.querySelector('#modalLayer .modal-backdrop'));
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function slugify(value, fallback = 'board') {
  const slug = String(value || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || fallback;
}

export function isPromise(value) {
  return Boolean(value && typeof value.then === 'function');
}

export function announce(message) {
  const live = document.getElementById('a11yLive');
  if (!live) return;
  live.textContent = '';
  // A microtask gap ensures repeated identical messages are announced.
  setTimeout(() => {
    live.textContent = message;
  }, 30);
}

export function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

export const PLATFORM_MAC =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');

export const MOD_KEY = PLATFORM_MAC ? '⌘' : 'Ctrl';
