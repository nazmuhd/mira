/* Rich text: sanitised inline HTML, wrapping and canvas layout for
   per-range bold / italic / underline / strike-through runs. */

import { escapeHtml } from './lib.js';
import { fontFor, LINE_HEIGHT_RATIO, fontStackFor } from './text-layout.js';

const measureCanvas = document.createElement('canvas');
const measureCtx = measureCanvas.getContext('2d');
const parseCache = new Map();
const layoutCache = new Map();
const fitCache = new Map();
const MAX_CACHE = 1800;

const BLOCK_TAGS = new Set(['DIV', 'P', 'LI', 'H1', 'H2', 'H3']);

const TAG_MAP = {
  B: 'b',
  STRONG: 'b',
  I: 'i',
  EM: 'i',
  U: 'u',
  S: 's',
  STRIKE: 's',
  BR: 'br',
  DIV: 'div',
  P: 'p',
  UL: 'ul',
  OL: 'ol',
  LI: 'li',
  H1: 'h1',
  H2: 'h2',
  H3: 'h3',
};
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'IMG', 'OBJECT', 'EMBED', 'LINK', 'META']);

function safeCssColor(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (/^#[0-9a-f]{3,8}$/i.test(text)) return text;
  if (/^rgba?\([\d\s.,%]+\)$/i.test(text)) return text;
  if (/^[a-z]{3,20}$/i.test(text)) return text;
  return '';
}

export function familyFromCss(value) {
  const text = String(value || '').toLowerCase();
  if (!text) return '';
  if (text.includes('mono')) return 'mono';
  if (text.includes('inter') || text.includes('sans')) return 'sans';
  if (text.includes('georgia') || text.includes('times') || text.includes('serif')) return 'serif';
  if (text.includes('print') || text.includes('comic') || text.includes('cursive')) return 'hand';
  if (text.includes('trebuchet') || text.includes('tahoma')) return 'display';
  return '';
}

export function normalizeLink(value) {
  const text = String(value || '').trim();
  if (!text || text.length > 2048) return '';
  if (!/^(https?:\/\/|mailto:|tel:)/i.test(text)) return '';
  return text;
}

export function plainTextToHtml(text) {
  return escapeHtml(String(text ?? '')).replace(/\n/g, '<br>');
}

export function richHtmlHasFormatting(html) {
  const source = String(html || '');
  if (/<(b|strong|i|em|u|s|strike|ul|ol|li|h1|h2|h3|a|span)(\s|>)/i.test(source)) return true;
  return /<[^>]+\bstyle\s*=\s*["'][^"']*(text-align|font-size|font-family|line-height|color)\s*:/i.test(source);
}

/** Keeps only inline formatting, lists, safe links and line breaks. */
export function sanitizeRichHtml(html) {
  if (!html) return '';
  const template = document.createElement('template');
  template.innerHTML = String(html);
  const out = document.createElement('div');

  const copy = (node, target) => {
    if (node.nodeType === 3) {
      target.appendChild(document.createTextNode(String(node.nodeValue || '')));
      return;
    }
    if (node.nodeType !== 1) return;
    if (DROP_TAGS.has(node.tagName)) return;
    if (node.tagName === 'SPAN') {
      const size = Number.parseFloat(node.style?.fontSize || '');
      const family = familyFromCss(node.style?.fontFamily || '');
      const lineHeight = Number.parseFloat(node.style?.lineHeight || '');
      const color = safeCssColor(node.style?.color);
      const styles = [];
      if (color) styles.push(`color:${color}`);
      if (Number.isFinite(size) && size >= 6 && size <= 400) {
        styles.push(`font-size:${Math.round(size * 10) / 10}px`);
      }
      if (family) styles.push(`font-family:${fontStackFor(family)}`);
      if (Number.isFinite(lineHeight) && lineHeight >= 0.8 && lineHeight <= 4) {
        styles.push(`line-height:${Math.round(lineHeight * 100) / 100}`);
      }
      if (!styles.length) {
        for (const child of node.childNodes) copy(child, target);
        return;
      }
      const span = document.createElement('span');
      span.setAttribute('style', styles.join(';'));
      target.appendChild(span);
      for (const child of node.childNodes) copy(child, span);
      return;
    }
    if (node.tagName === 'A') {
      const href = normalizeLink(node.getAttribute('href'));
      if (!href) {
        for (const child of node.childNodes) copy(child, target);
        return;
      }
      const link = document.createElement('a');
      link.setAttribute('href', href);
      target.appendChild(link);
      for (const child of node.childNodes) copy(child, link);
      return;
    }
    const tag = TAG_MAP[node.tagName];
    if (!tag) {
      for (const child of node.childNodes) copy(child, target);
      return;
    }
    const el = document.createElement(tag);
    target.appendChild(el);
    if (tag === 'br') return;
    if (tag === 'p' || tag === 'h1' || tag === 'h2' || tag === 'h3') {
      const align = node.style?.textAlign;
      if (align === 'left' || align === 'center' || align === 'right') el.style.textAlign = align;
    }
    for (const child of node.childNodes) copy(child, el);
  };

  for (const child of template.content.childNodes) copy(child, out);
  return out.innerHTML;
}

/** Scale every explicit px font-size in rich HTML by a ratio. */
export function scaleRichTextSize(html, ratio) {
  if (!html || !Number.isFinite(ratio) || ratio <= 0 || ratio === 1) return html;
  const root = document.createElement('div');
  root.innerHTML = html;
  root.querySelectorAll('[style*="font-size"]').forEach((el) => {
    const size = Number.parseFloat(el.style.fontSize || '');
    if (!Number.isFinite(size)) return;
    const next = Math.max(6, Math.min(400, Math.round(size * ratio * 10) / 10));
    el.style.fontSize = `${next}px`;
  });
  return root.innerHTML;
}

/** Remove explicit bold/italic wrappers while keeping their contents. */
export function stripRichFormatting(html, field) {
  if (!html) return html;
  const tags = field === 'bold' ? 'b,strong' : field === 'italic' ? 'i,em' : '';
  if (!tags) return html;
  const root = document.createElement('div');
  root.innerHTML = html;
  for (const el of [...root.querySelectorAll(tags)]) {
    const parent = el.parentNode;
    if (!parent) continue;
    while (el.firstChild) parent.insertBefore(el.firstChild, el);
    parent.removeChild(el);
  }
  return root.innerHTML;
}

function parse(html) {
  const key = String(html || '');
  const hit = parseCache.get(key);
  if (hit) return hit;

  const template = document.createElement('template');
  template.innerHTML = key;
  const paragraphs = [{ runs: [], list: null, heading: null }];
  const listStack = [];
  const current = () => paragraphs[paragraphs.length - 1];
  const pushParagraph = () => paragraphs.push({ runs: [], list: null, heading: null });

  const pushText = (value, style) => {
    const parts = String(value || '').replace(/\u00a0/g, ' ').split('\n');
    parts.forEach((part, index) => {
      if (index > 0) pushParagraph();
      if (!part) return;
      current().runs.push({ text: part, ...style });
    });
  };

  const walk = (node, style) => {
    if (node.nodeType === 9 || node.nodeType === 11) {
      for (const child of node.childNodes) walk(child, style);
      return;
    }
    if (node.nodeType === 3) {
      pushText(node.nodeValue, style);
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'IFRAME') return;
    if (tag === 'UL' || tag === 'OL') {
      listStack.push({ ordered: tag === 'OL', count: 0 });
      for (const child of node.childNodes) walk(child, style);
      listStack.pop();
      return;
    }
    if (tag === 'LI') {
      if (current().runs.length || current().list) pushParagraph();
      const list = listStack[listStack.length - 1];
      if (list) {
        list.count += 1;
        current().list = { type: list.ordered ? 'ol' : 'ul', index: list.count };
      }
      for (const child of node.childNodes) walk(child, style);
      pushParagraph();
      return;
    }
    if (tag === 'BR') {
      pushParagraph();
      return;
    }
    if (tag === 'A') {
      const href = normalizeLink(node.getAttribute('href'));
      const next = { ...style };
      if (href) next.link = href;
      for (const child of node.childNodes) walk(child, next);
      return;
    }
    if (tag === 'SPAN') {
      const next = { ...style };
      const size = Number.parseFloat(node.style?.fontSize || '');
      const family = familyFromCss(node.style?.fontFamily || '');
      const lineHeight = Number.parseFloat(node.style?.lineHeight || '');
      const color = safeCssColor(node.style?.color);
      if (color) next.color = color;
      if (Number.isFinite(size) && size >= 6 && size <= 400) next.fontSize = size;
      if (family) next.family = family;
      if (Number.isFinite(lineHeight) && lineHeight >= 0.8 && lineHeight <= 4) next.lineHeight = lineHeight;
      for (const child of node.childNodes) walk(child, next);
      return;
    }
    const next = { ...style };
    if (tag === 'B' || tag === 'STRONG') next.bold = true;
    if (tag === 'I' || tag === 'EM') next.italic = true;
    if (tag === 'U') next.underline = true;
    if (tag === 'S' || tag === 'STRIKE') next.strike = true;
    if (BLOCK_TAGS.has(tag) && current().runs.length) pushParagraph();
    if (tag === 'H1' || tag === 'H2' || tag === 'H3') current().heading = Number(tag[1]);
    for (const child of node.childNodes) walk(child, next);
    if (BLOCK_TAGS.has(tag)) pushParagraph();
  };

  walk(template.content, {});
  while (
    paragraphs.length > 1 &&
    paragraphs[paragraphs.length - 1].runs.length === 0 &&
    !paragraphs[paragraphs.length - 1].list &&
    !paragraphs[paragraphs.length - 1].heading
  ) {
    paragraphs.pop();
  }

  const result = paragraphs.map((paragraph) => {
    const merged = [];
    for (const run of paragraph.runs) {
      const last = merged[merged.length - 1];
      if (
        last &&
        Boolean(last.bold) === Boolean(run.bold) &&
        Boolean(last.italic) === Boolean(run.italic) &&
        Boolean(last.underline) === Boolean(run.underline) &&
        Boolean(last.strike) === Boolean(run.strike) &&
        (last.link || '') === (run.link || '') &&
        (last.fontSize || 0) === (run.fontSize || 0) &&
        (last.family || '') === (run.family || '') &&
        (last.lineHeight || 0) === (run.lineHeight || 0)
      ) {
        last.text += run.text;
      } else {
        merged.push({ ...run });
      }
    }
    return { runs: merged, list: paragraph.list, heading: paragraph.heading || null };
  });

  if (parseCache.size > MAX_CACHE) parseCache.clear();
  parseCache.set(key, result);
  return result;
}

function charsFromRuns(runs) {
  const chars = [];
  for (const run of runs) {
    for (const ch of run.text) {
      chars.push({
        ch,
        bold: Boolean(run.bold),
        italic: Boolean(run.italic),
        underline: Boolean(run.underline),
        strike: Boolean(run.strike),
        link: run.link || '',
        fontSize: run.fontSize || 0,
        family: run.family || '',
        lineHeight: run.lineHeight || 0,
      });
    }
  }
  return chars;
}

function measureChar(ch, style, fontSize, baseBold, baseItalic, family = 'sans') {
  measureCtx.font = fontFor({
    fontSize: style.fontSize || fontSize,
    bold: Boolean(baseBold || style.bold),
    italic: Boolean(baseItalic || style.italic),
    family: style.family || family,
  });
  return measureCtx.measureText(ch).width;
}

function mergeLineRuns(chars, fontSize, baseBold, baseItalic, family = 'sans') {
  const runs = [];
  for (const char of chars) {
    const last = runs[runs.length - 1];
    if (
      last &&
      last.bold === char.bold &&
      last.italic === char.italic &&
      last.underline === char.underline &&
      last.strike === char.strike &&
      (last.link || '') === (char.link || '') &&
      (last.fontSize || 0) === (char.fontSize || 0) &&
      (last.family || '') === (char.family || '') &&
      (last.lineHeight || 0) === (char.lineHeight || 0)
    ) {
      last.text += char.ch;
    } else {
      runs.push({
        text: char.ch,
        bold: char.bold,
        italic: char.italic,
        underline: char.underline,
        strike: char.strike,
        link: char.link || '',
        fontSize: char.fontSize || 0,
        family: char.family || '',
        lineHeight: char.lineHeight || 0,
        width: 0,
      });
    }
  }
  for (const run of runs) {
    measureCtx.font = fontFor({
      fontSize: run.fontSize || fontSize,
      bold: Boolean(baseBold || run.bold),
      italic: Boolean(baseItalic || run.italic),
      family: run.family || family,
    });
    run.width = measureCtx.measureText(run.text).width;
  }
  return runs;
}

export function layoutRichText(html, maxWidth, {
  fontSize = 16,
  bold = false,
  italic = false,
  family = 'sans',
  lineHeightRatio = LINE_HEIGHT_RATIO,
} = {}) {
  const width = Math.max(8, Math.round(maxWidth * 2) / 2);
  const key = `${fontSize}|${bold}|${italic}|${family}|${lineHeightRatio}|${width}|${html}`;
  const hit = layoutCache.get(key);
  if (hit) return hit;

  const paragraphs = parse(html);
  const lines = [];
  const lineHeight = Math.round(fontSize * lineHeightRatio * 100) / 100;
  const headingScale = { 1: 1.65, 2: 1.35, 3: 1.18 };
  let widest = 0;
  let totalHeight = 0;

  for (const paragraph of paragraphs) {
    const scale = paragraph.heading ? headingScale[paragraph.heading] || 1 : 1;
    const paraSize = fontSize * scale;
    const paraLineHeight = Math.round(paraSize * lineHeightRatio * 100) / 100;
    const chars = charsFromRuns(paragraph.runs);
    let prefix = '';
    let indent = 0;
    if (paragraph.list) {
      prefix = paragraph.list.type === 'ul' ? '•' : `${paragraph.list.index}.`;
      measureCtx.font = fontFor({ fontSize: paraSize, bold, italic, family });
      indent = measureCtx.measureText(prefix).width + 10;
    }
    if (!chars.length) {
      lines.push({ runs: [], width: indent, indent, prefix, fontSize: paraSize, lineHeight: paraLineHeight });
      widest = Math.max(widest, indent);
      totalHeight += paraLineHeight;
      continue;
    }
    const available = Math.max(8, width - indent);
    let index = 0;
    let firstLine = true;
    while (index < chars.length) {
      let lineWidth = 0;
      let lineSize = paraSize;
      let lineHeightPx = paraLineHeight;
      let end = index;
      let lastSpace = -1;
      while (end < chars.length) {
        const w = measureChar(chars[end].ch, chars[end], paraSize, bold, italic, family);
        if (lineWidth + w > available && end > index) break;
        if (chars[end].ch === ' ') lastSpace = end;
        lineWidth += w;
        const charSize = chars[end].fontSize || paraSize;
        lineSize = Math.max(lineSize, charSize);
        lineHeightPx = Math.max(lineHeightPx, charSize * (chars[end].lineHeight || lineHeightRatio));
        end += 1;
      }
      const currentLineHeight = Math.round(lineHeightPx * 100) / 100;
      let lineEnd = end;
      if (end < chars.length && lastSpace >= index) lineEnd = lastSpace;
      const slice = chars.slice(index, lineEnd);
      while (slice.length && slice[slice.length - 1].ch === ' ') slice.pop();
      const lineRuns = mergeLineRuns(slice, paraSize, bold, italic, family);
      const realWidth = lineRuns.reduce((sum, run) => sum + run.width, 0);
      const totalWidth = indent + realWidth;
      widest = Math.max(widest, totalWidth);
      lines.push({
        runs: lineRuns,
        width: totalWidth,
        indent,
        prefix: firstLine ? prefix : '',
        fontSize: lineSize,
        lineHeight: currentLineHeight,
      });
      totalHeight += currentLineHeight;
      firstLine = false;
      index = lineEnd === index ? index + 1 : lineEnd;
      while (index < chars.length && chars[index].ch === ' ') index += 1;
    }
  }

  const result = {
    lines,
    lineHeight,
    width: widest,
    height: Math.max(lineHeight, totalHeight),
    fontSize,
  };
  if (layoutCache.size > MAX_CACHE) layoutCache.clear();
  layoutCache.set(key, result);
  return result;
}

export function fitRichText(html, maxWidth, maxHeight, {
  fontSize = 16,
  bold = false,
  italic = false,
  minSize = 8,
  family = 'sans',
  lineHeightRatio = LINE_HEIGHT_RATIO,
} = {}) {
  const key = `${html}|${Math.round(maxWidth)}|${Math.round(maxHeight)}|${fontSize}|${bold}|${italic}|${minSize}|${family}|${lineHeightRatio}`;
  const hit = fitCache.get(key);
  if (hit) return hit;

  let size = fontSize;
  let layout = layoutRichText(html, maxWidth, { fontSize: size, bold, italic, family, lineHeightRatio });
  while (
    size > minSize &&
    (layout.height > maxHeight + 0.5 || layout.width > maxWidth + 0.5)
  ) {
    size -= 1;
    layout = layoutRichText(html, maxWidth, { fontSize: size, bold, italic, family, lineHeightRatio });
  }
  const result = { ...layout, fontSize: Math.max(size, minSize) };
  if (fitCache.size > MAX_CACHE) fitCache.clear();
  fitCache.set(key, result);
  return result;
}

export function drawRichTextBlock(g, layout, box, {
  align = 'left',
  valign = 'middle',
  color = '#1A1A1A',
  bold = false,
  italic = false,
  family = 'sans',
} = {}) {
  const total = layout.lines.reduce((sum, line) => sum + (line.lineHeight || layout.lineHeight), 0);
  let sy = box.y;
  if (valign === 'middle') sy = box.y + (box.h - total) / 2;
  else if (valign === 'bottom') sy = box.y + box.h - total;

  g.save();
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  g.fillStyle = color;
  let y = sy;
  for (const line of layout.lines) {
    const size = line.fontSize || layout.fontSize;
    const lineH = line.lineHeight || layout.lineHeight;
    // Match CSS line boxes: the baseline sits after half-leading + ascent.
    g.font = fontFor({
      fontSize: size,
      bold: Boolean(bold),
      italic: Boolean(italic),
      family,
    });
    const metrics = g.measureText('Mg');
    let ascent = metrics.fontBoundingBoxAscent;
    let descent = metrics.fontBoundingBoxDescent;
    if (!Number.isFinite(ascent) || ascent <= 0) {
      ascent = size * 0.8;
      descent = size * 0.2;
    } else if (!Number.isFinite(descent)) {
      descent = 0;
    }
    const baselineY = y + Math.max(0, (lineH - (ascent + descent)) / 2) + ascent;
    const x = align === 'center'
      ? box.x + (box.w - line.width) / 2
      : align === 'right'
        ? box.x + box.w - line.width
        : box.x;
    if (line.prefix) {
      g.font = fontFor({
        fontSize: size,
        bold: Boolean(bold),
        italic: Boolean(italic),
        family,
      });
      g.fillText(line.prefix, x, baselineY);
    }
    let runX = x + (line.indent || 0);
    for (const run of line.runs) {
      const runSize = run.fontSize || size;
      const runFamily = run.family || family;
      g.font = fontFor({
        fontSize: runSize,
        bold: Boolean(bold || run.bold),
        italic: Boolean(italic || run.italic),
        family: runFamily,
      });
      g.fillStyle = run.link ? '#2f5bff' : (run.color || color);
      g.fillText(run.text, runX, baselineY);
      if (run.underline || run.link) {
        g.fillRect(runX, baselineY + runSize * 0.08, run.width, Math.max(1, runSize * 0.065));
      }
      if (run.strike) {
        g.fillRect(runX, baselineY - runSize * 0.3, run.width, Math.max(1, runSize * 0.065));
      }
      runX += run.width;
    }
    y += lineH;
  }
  g.restore();
}

export function clearRichTextCache() {
  parseCache.clear();
  layoutCache.clear();
  fitCache.clear();
}

/** Returns the href of a link run under a world-space point, or ''. */
export function richLinkAtPoint(obj, worldX, worldY) {
  if (!obj?.rich) return '';
  const family = obj.fontFamily || 'sans';
  const ratio = obj.lineHeight || 1.35;
  const bold = Boolean(obj.bold);
  const italic = Boolean(obj.italic);
  const size = obj.fontSize || 16;
  let layout = null;
  let box = null;
  let align = 'left';
  let valign = 'top';

  if (obj.type === 'text') {
    const pad = 6;
    const width = Math.max(20, obj.w - pad * 2);
    layout = layoutRichText(obj.rich, width, {
      fontSize: size, bold, italic, family, lineHeightRatio: ratio,
    });
    box = { x: obj.x + pad, y: obj.y + pad, w: width, h: layout.height };
    align = obj.align || 'left';
  } else if (obj.type === 'sticky') {
    const pad = 16;
    const width = Math.max(1, obj.w - pad * 2);
    const height = Math.max(1, obj.h - pad * 2);
    layout = fitRichText(obj.rich, width, height, {
      fontSize: size, bold, italic, family, lineHeightRatio: ratio,
    });
    box = { x: obj.x + pad, y: obj.y + pad, w: width, h: height };
    align = obj.align || 'center';
    valign = 'middle';
  } else if (obj.type === 'shape') {
    const padX = 18;
    const padY = 12;
    const width = Math.max(1, obj.w - padX * 2);
    const height = Math.max(1, obj.h - padY * 2);
    layout = fitRichText(obj.rich, width, height, {
      fontSize: size, bold, italic, family, lineHeightRatio: ratio,
    });
    box = { x: obj.x + padX, y: obj.y + padY, w: width, h: height };
    align = obj.align || 'center';
    valign = 'middle';
  } else {
    return '';
  }

  let px = worldX;
  let py = worldY;
  if (obj.rotation) {
    const cx = obj.x + obj.w / 2;
    const cy = obj.y + (obj.type === 'text' ? layout.height / 2 + 6 : obj.h / 2);
    const angle = (-obj.rotation * Math.PI) / 180;
    const dx = px - cx;
    const dy = py - cy;
    px = cx + dx * Math.cos(angle) - dy * Math.sin(angle);
    py = cy + dx * Math.sin(angle) + dy * Math.cos(angle);
  }

  const total = layout.lines.reduce((sum, line) => sum + (line.lineHeight || layout.lineHeight), 0);
  let y = box.y;
  if (valign === 'middle') y = box.y + (box.h - total) / 2;
  else if (valign === 'bottom') y = box.y + box.h - total;

  for (const line of layout.lines) {
    const height = line.lineHeight || layout.lineHeight;
    if (py >= y && py <= y + height) {
      const x = align === 'center'
        ? box.x + (box.w - line.width) / 2
        : align === 'right'
          ? box.x + box.w - line.width
          : box.x;
      let runX = x + (line.indent || 0);
      for (const run of line.runs) {
        if (run.link && px >= runX && px <= runX + run.width) return run.link;
        runX += run.width;
      }
      return '';
    }
    y += height;
  }
  return '';
}
