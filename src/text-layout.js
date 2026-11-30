/* Text measurement + word wrapping. Canvas text is surprisingly expensive to
   measure every frame, so every layout is cached by (text, width, font). The
   cache is cleared when the Inter webfont finishes loading. */

const FONT_STACKS = {
  sans: '"Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
  serif: 'Georgia, "Times New Roman", Cambria, serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
  hand: '"Segoe Print", "Bradley Hand", "Comic Sans MS", cursive',
  display: '"Trebuchet MS", "Segoe UI", Tahoma, sans-serif',
};

export const FONT_FAMILIES = ['sans', 'serif', 'mono', 'hand', 'display'];

export function fontStackFor(family) {
  return FONT_STACKS[family] || FONT_STACKS.sans;
}

const measureCanvas = document.createElement('canvas');
const measureCtx = measureCanvas.getContext('2d');
const layoutCache = new Map();
const fitCache = new Map();
const MAX_CACHE = 5000;

export const LINE_HEIGHT_RATIO = 1.35;

export function fontFor({ fontSize = 16, bold = false, italic = false, family = 'sans' } = {}) {
  return `${italic ? 'italic ' : ''}${bold ? 600 : 400} ${fontSize}px ${fontStackFor(family)}`;
}

function cacheSet(cache, key, value) {
  if (cache.size > MAX_CACHE) cache.clear();
  cache.set(key, value);
  return value;
}

function splitLongWord(word, maxWidth, font) {
  const parts = [];
  let chunk = '';
  for (const char of word) {
    const test = chunk + char;
    if (chunk && measureCtx.measureText(test).width > maxWidth) {
      parts.push(chunk);
      chunk = char;
    } else {
      chunk = test;
    }
  }
  if (chunk) parts.push(chunk);
  return parts;
}

/**
 * Wrap text into lines that fit maxWidth.
 * @returns {{lines: string[], lineHeight: number, width: number, height: number}}
 */
export function layoutText(text, maxWidth, font, fontSize, lineHeightRatio = LINE_HEIGHT_RATIO) {
  const width = Math.max(8, Math.round(maxWidth * 2) / 2);
  const key = `${font}|${width}|${lineHeightRatio}|${text}`;
  const hit = layoutCache.get(key);
  if (hit) return hit;

  measureCtx.font = font;
  const lines = [];
  let widest = 0;

  const paragraphs = String(text ?? '').split('\n');
  for (const paragraph of paragraphs) {
    if (paragraph === '') {
      lines.push('');
      continue;
    }
    const words = paragraph.split(' ');
    let line = '';
    for (let i = 0; i < words.length; i += 1) {
      const word = words[i];
      const test = line ? `${line} ${word}` : word;
      if (measureCtx.measureText(test).width <= width) {
        line = test;
        continue;
      }
      if (line) {
        lines.push(line);
        line = '';
      }
      if (measureCtx.measureText(word).width > width) {
        const chunks = splitLongWord(word, width, font);
        for (let c = 0; c < chunks.length - 1; c += 1) lines.push(chunks[c]);
        line = chunks[chunks.length - 1] || '';
      } else {
        line = word;
      }
    }
    lines.push(line);
  }

  for (const line of lines) {
    widest = Math.max(widest, measureCtx.measureText(line).width);
  }

  const lineHeight = Math.round(fontSize * lineHeightRatio * 100) / 100;
  return cacheSet(layoutCache, key, {
    lines,
    lineHeight,
    width: widest,
    height: Math.max(lineHeight, lines.length * lineHeight),
  });
}

/**
 * Shrink a font size until the wrapped text fits both dimensions.
 * Used for sticky notes and shape labels (Miro keeps notes fixed-size and
 * scales the text down instead of overflowing).
 */
export function fitText(text, maxWidth, maxHeight, {
  fontSize = 16,
  bold = false,
  italic = false,
  minSize = 8,
  family = 'sans',
  lineHeightRatio = LINE_HEIGHT_RATIO,
} = {}) {
  const key = `${text}|${Math.round(maxWidth)}|${Math.round(maxHeight)}|${fontSize}|${bold}|${italic}|${minSize}|${family}|${lineHeightRatio}`;
  const hit = fitCache.get(key);
  if (hit) return hit;

  let size = fontSize;
  let layout = null;
  while (size >= minSize) {
    const font = fontFor({ fontSize: size, bold, italic, family });
    layout = layoutText(text, maxWidth, font, size, lineHeightRatio);
    const fits = layout.height <= maxHeight + 0.5 && layout.width <= maxWidth + 0.5;
    if (fits) break;
    size -= 1;
  }
  const result = { ...layout, fontSize: Math.max(size, minSize) };
  return cacheSet(fitCache, key, result);
}

export function measureSingleLine(text, font) {
  measureCtx.font = font;
  return measureCtx.measureText(text).width;
}

/** Height of a free text object (text boxes grow with their content). */
export function textBlockHeight(text, width, fontSize, bold = false, italic = false, family = 'sans', lineHeightRatio = LINE_HEIGHT_RATIO) {
  const font = fontFor({ fontSize, bold, italic, family });
  const pad = 6;
  const layout = layoutText(text || ' ', Math.max(20, width - pad * 2), font, fontSize, lineHeightRatio);
  return Math.max(fontSize * 1.4, layout.height + pad * 2);
}

export function clearTextCache() {
  layoutCache.clear();
  fitCache.clear();
}
