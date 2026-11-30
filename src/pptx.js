/* Native PPTX import: unzips the presentation, reads slides, themes and
   relationships, and reconstructs slide contents as plain geometry (shapes,
   text boxes, pictures, tables, lines) that the board can render natively.
   No server, no Office runtime: everything is parsed locally. */

const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const C = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const DGM = 'http://schemas.openxmlformats.org/drawingml/2006/diagram';

const nextFrame = () => new Promise((resolve) => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
  else setTimeout(resolve, 0);
});

const EMU_PER_PX = 9525; // 914400 EMU/inch ÷ 96 px/inch
const px = (value) => (Number(value) || 0) / EMU_PER_PX;

const DEFAULT_THEME = {
  dk1: '#000000',
  lt1: '#FFFFFF',
  dk2: '#44546A',
  lt2: '#E7E6E6',
  accent1: '#4472C4',
  accent2: '#ED7D31',
  accent3: '#A5A5A5',
  accent4: '#FFC000',
  accent5: '#5B9BD5',
  accent6: '#70AD47',
  hlink: '#0563C1',
  folHlink: '#954F72',
};

const PRESET_COLORS = {
  black: '#000000',
  white: '#FFFFFF',
  red: '#FF0000',
  green: '#008000',
  blue: '#0000FF',
  yellow: '#FFFF00',
  gray: '#808080',
  grey: '#808080',
  orange: '#FFA500',
  purple: '#800080',
  cyan: '#00FFFF',
  magenta: '#FF00FF',
};

const GEOMETRY_MAP = {
  rect: 'rect',
  roundRect: 'round',
  ellipse: 'ellipse',
  triangle: 'triangle',
  rtTriangle: 'triangle',
  diamond: 'diamond',
  star5: 'star',
  star4: 'star',
  star6: 'star',
  star8: 'star',
  pentagon: 'pentagon',
  hexagon: 'hexagon',
  heptagon: 'pentagon',
  octagon: 'octagon',
  decagon: 'octagon',
  parallelogram: 'parallelogram',
  trapezoid: 'trapezoid',
  pill: 'pill',
  wedgeRoundRectCallout: 'speech',
  wedgeEllipseCallout: 'speech',
  wedgeRectCallout: 'speech',
  flowChartDocument: 'document',
  flowChartInputOutput: 'parallelogram',
  flowChartDecision: 'diamond',
  flowChartConnector: 'ellipse',
  chevron: 'chevron',
  cloud: 'cloud',
  cloudCallout: 'cloud',
  heart: 'heart',
  lightningBolt: 'lightning',
  rightArrow: 'block-arrow-right',
  leftArrow: 'block-arrow-left',
  upArrow: 'block-arrow-right',
  downArrow: 'block-arrow-right',
  leftRightArrow: 'double-arrow',
  plus: 'cross',
  mathPlus: 'cross',
  can: 'cylinder',
  frame: 'rect',
  plaque: 'round',
  bracketPair: 'brace',
};

const MIME_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  ico: 'image/x-icon',
};

function first(node, localName) {
  if (!node) return null;
  for (const child of node.children || []) {
    if (child.localName === localName) return child;
  }
  return null;
}

function nth(node, localName, index = 0) {
  if (!node) return null;
  let seen = 0;
  for (const child of node.children || []) {
    if (child.localName === localName) {
      if (seen === index) return child;
      seen += 1;
    }
  }
  return null;
}

function descendants(node, localName) {
  return node ? [...node.getElementsByTagNameNS(A, localName)] : [];
}

function attr(node, name) {
  return node?.getAttribute(name) || '';
}

function relAttr(node, name) {
  return node?.getAttributeNS(R, name) || node?.getAttribute(`r:${name}`) || '';
}

function normalizeTarget(fromPart, target) {
  if (!target || /^[a-z]+:/i.test(target)) return null;
  const cleaned = target.replace(/\\/g, '/');
  if (cleaned.startsWith('/')) return cleaned.slice(1);
  const base = fromPart.split('/').slice(0, -1);
  for (const part of cleaned.split('/')) {
    if (part === '..') base.pop();
    else if (part && part !== '.') base.push(part);
  }
  return base.join('/');
}

function parseRels(zip, strFromU8, partPath) {
  const dir = partPath.split('/').slice(0, -1).join('/');
  const file = partPath.split('/').pop();
  const relPath = `${dir}/_rels/${file}.rels`;
  const raw = zip[relPath];
  if (!raw) return new Map();
  const doc = new DOMParser().parseFromString(strFromU8(raw), 'application/xml');
  const map = new Map();
  for (const node of doc.getElementsByTagNameNS('*', 'Relationship')) {
    const id = node.getAttribute('Id');
    if (!id) continue;
    map.set(id, {
      target: node.getAttribute('Target') || '',
      external: node.getAttribute('TargetMode') === 'External',
      type: node.getAttribute('Type') || '',
    });
  }
  return map;
}

function parseTheme(zip, strFromU8) {
  const theme = { ...DEFAULT_THEME };
  const raw = zip['ppt/theme/theme1.xml'];
  if (!raw) return theme;
  try {
    const doc = new DOMParser().parseFromString(strFromU8(raw), 'application/xml');
    const scheme = doc.getElementsByTagNameNS(A, 'clrScheme')[0];
    if (!scheme) return theme;
    for (const slot of scheme.children) {
      const name = slot.localName;
      const srgb = first(slot, 'srgbClr');
      const sys = first(slot, 'sysClr');
      const value = srgb?.getAttribute('val') || sys?.getAttribute('lastClr');
      if (name && value) theme[name] = `#${value}`;
    }
  } catch (error) {
    console.warn('[pptx] theme parse failed', error);
  }
  return theme;
}

function colorFromNode(node, theme) {
  if (!node) return null;
  const srgb = first(node, 'srgbClr');
  if (srgb) return `#${srgb.getAttribute('val') || '000000'}`.slice(0, 7);
  const scheme = first(node, 'schemeClr');
  if (scheme) {
    const name = scheme.getAttribute('val');
    return theme[name] || (name === 'tx1' ? theme.dk1 : name === 'bg1' ? theme.lt1 : null);
  }
  const prst = first(node, 'prstClr');
  if (prst) return PRESET_COLORS[prst.getAttribute('val')] || null;
  const sys = first(node, 'sysClr');
  if (sys) return `#${sys.getAttribute('lastClr') || '000000'}`.slice(0, 7);
  return null;
}

function parseFill(properties, theme) {
  if (!properties) return { color: null, none: false };
  const noFill = first(properties, 'noFill');
  if (noFill) return { color: null, none: true };
  const solid = first(properties, 'solidFill');
  if (solid) return { color: colorFromNode(solid, theme), none: false };
  const gradient = first(properties, 'gradFill');
  if (gradient) {
    const stops = [...gradient.getElementsByTagNameNS(A, 'gs')]
      .map((stop) => ({
        at: Math.min(1, Math.max(0, Number(stop.getAttribute('pos') || 0) / 100000)),
        color: colorFromNode(stop, theme),
      }))
      .filter((stop) => stop.color)
      .sort((a, b) => a.at - b.at)
      .slice(0, 8);
    const lin = first(gradient, 'lin');
    const angle = lin ? Number(lin.getAttribute('ang') || 0) / 60000 : 90;
    if (stops.length >= 2) {
      return {
        color: stops[Math.floor(stops.length / 2)].color,
        none: false,
        gradient: { angle, stops },
      };
    }
    return { color: stops[0]?.color || null, none: false };
  }
  const pattern = first(properties, 'pattFill');
  if (pattern) return { color: colorFromNode(pattern, theme), none: false };
  return { color: null, none: false };
}

function readXfrm(node) {
  const xfrm = first(node, 'xfrm');
  if (!xfrm) return null;
  const off = first(xfrm, 'off');
  const ext = first(xfrm, 'ext');
  if (!off || !ext) return null;
  return {
    x: px(off.getAttribute('x')),
    y: px(off.getAttribute('y')),
    w: px(ext.getAttribute('cx')),
    h: px(ext.getAttribute('cy')),
    rotation: Number(xfrm.getAttribute('rot') || 0) / 60000,
    flipH: xfrm.getAttribute('flipH') === '1',
    flipV: xfrm.getAttribute('flipV') === '1',
  };
}

function paragraphText(paragraph) {
  let text = '';
  for (const node of paragraph.children) {
    if (node.localName === 'r' || node.localName === 'fld') {
      const t = node.getElementsByTagNameNS(A, 't')[0];
      text += t?.textContent || '';
    } else if (node.localName === 'br') {
      text += '\n';
    }
  }
  return text;
}

function runStyle(paragraph, theme, inherited = null) {
  const run = first(paragraph, 'r');
  const rPr = run ? first(run, 'rPr') : first(paragraph, 'endParaRPr');
  const sizeAttr = rPr?.getAttribute('sz');
  const size = Number(sizeAttr || 0);
  const boldAttr = rPr?.getAttribute('b');
  const italicAttr = rPr?.getAttribute('i');
  const fill = rPr ? first(rPr, 'solidFill') : null;
  return {
    fontSize: size
      ? Math.max(8, Math.min(220, size * (96 / 72) / 100))
      : inherited?.fontSize || 18,
    bold: boldAttr != null ? boldAttr === '1' || boldAttr === 'true' : Boolean(inherited?.bold),
    italic: italicAttr != null ? italicAttr === '1' || italicAttr === 'true' : Boolean(inherited?.italic),
    color: fill ? colorFromNode(fill, theme) : inherited?.color || null,
  };
}

function parseTextBody(txBody, theme, inherited = null) {
  if (!txBody) return null;
  const paragraphs = [...txBody.children].filter((node) => node.localName === 'p');
  const lines = [];
  let style = null;
  let align = null;

  for (const paragraph of paragraphs) {
    const pPr = first(paragraph, 'pPr');
    const algn = pPr?.getAttribute('algn');
    if (!align && algn) align = algn === 'ctr' ? 'center' : algn === 'r' ? 'right' : 'left';
    let text = paragraphText(paragraph).replace(/\r/g, '');
    const bullet = pPr && ['buChar', 'buAutoNum', 'buBlip'].some((name) => first(pPr, name));
    if (bullet && text.trim()) text = `• ${text}`;
    if (text.trim()) lines.push(text);
    if (!style) style = runStyle(paragraph, theme, inherited);
  }

  if (!lines.length) return null;
  const bodyPr = first(txBody, 'bodyPr');
  const autofit = bodyPr ? first(bodyPr, 'normAutofit') : null;
  const scale = Number(autofit?.getAttribute('fontScale') || 100000) / 100000;
  const base = style || { fontSize: inherited?.fontSize || 18, bold: Boolean(inherited?.bold), italic: Boolean(inherited?.italic), color: inherited?.color || null };
  return {
    text: lines.join('\n').slice(0, 6000),
    fontSize: Math.max(6, base.fontSize * (Number.isFinite(scale) ? scale : 1)),
    bold: base.bold,
    italic: base.italic,
    color: base.color,
    align: align || inherited?.align || 'left',
  };
}

function parseLineStyle(properties, theme) {
  const ln = first(properties, 'ln');
  if (!ln) return { color: null, width: 1, dash: false, arrowStart: false, arrowEnd: false };
  const noFill = first(ln, 'noFill');
  const fill = first(ln, 'solidFill');
  const head = first(ln, 'headEnd');
  const tail = first(ln, 'tailEnd');
  const dash = first(ln, 'prstDash');
  return {
    color: noFill ? null : fill ? colorFromNode(fill, theme) : null,
    width: Math.max(0.5, Math.min(24, px(ln.getAttribute('w') || 9525))),
    dash: Boolean(dash) && dash.getAttribute('val') !== 'solid',
    arrowStart: Boolean(head) && head.getAttribute('type') !== 'none',
    arrowEnd: Boolean(tail) && tail.getAttribute('type') !== 'none',
  };
}

function imageDataUrl(zip, rels, partPath, node) {
  const relId = relAttr(node, 'embed');
  const rel = rels.get(relId);
  if (!rel || rel.external) return null;
  const target = normalizeTarget(partPath, rel.target);
  const bytes = target ? zip[target] : null;
  if (!bytes) return null;
  const ext = (target.split('.').pop() || '').toLowerCase();
  const mime = MIME_BY_EXT[ext];
  if (!mime) return null; // EMF/WMF and other formats cannot be rendered by the browser.
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

function parseTable(graphicFrame, rect, theme) {
  const tbl = graphicFrame.getElementsByTagNameNS(A, 'tbl')[0];
  if (!tbl) return null;
  const tableGrid = tbl.getElementsByTagNameNS(A, 'tblGrid')[0];
  const grid = tableGrid
    ? [...tableGrid.children].filter((node) => node.localName === 'gridCol')
    : [...tbl.getElementsByTagNameNS(A, 'gridCol')];
  const trs = [...tbl.children].filter((node) => node.localName === 'tr');
  if (!trs.length || !grid.length) return null;

  const cols = Math.min(12, grid.length);
  const rows = Math.min(40, trs.length);
  const widthsPx = grid.slice(0, cols).map((col) => Math.max(1, px(col.getAttribute('w'))));
  const minWidth = Math.min(...widthsPx);
  const cells = [];
  const fills = [];

  for (let r = 0; r < rows; r += 1) {
    const row = [];
    const rowFills = [];
    const tcs = [...trs[r].children].filter((node) => node.localName === 'tc');
    for (let c = 0; c < cols; c += 1) {
      const tc = tcs[c];
      if (!tc) {
        row.push('');
        rowFills.push(null);
        continue;
      }
      const txBody = first(tc, 'txBody');
      const parsed = parseTextBody(txBody, theme);
      row.push(parsed ? parsed.text.replace(/\n+/g, ' ').slice(0, 300) : '');
      const tcPr = first(tc, 'tcPr');
      rowFills.push(tcPr ? parseFill(tcPr, theme).color : null);
    }
    cells.push(row);
    fills.push(rowFills);
  }

  const bodyFill = fills.slice(1).flat().find(Boolean) || fills.flat().find(Boolean) || '#FFFFFF';
  const firstRowFill = fills[0]?.find(Boolean) || null;
  const hasHeaderRow = Boolean(firstRowFill && firstRowFill !== bodyFill);
  const fontSizes = trs
    .slice(0, rows)
    .flatMap((tr) => descendants(tr, 'rPr').map((rPr) => Number(rPr.getAttribute('sz') || 0)))
    .filter(Boolean);
  const fontSize = fontSizes.length
    ? Math.max(8, Math.min(40, (Math.min(...fontSizes) / 100) * (96 / 72)))
    : 14;

  return {
    kind: 'table',
    x: rect.x,
    y: rect.y,
    w: rect.w,
    h: rect.h,
    rows,
    cols,
    cells,
    colWidths: widthsPx.map((width) => Math.max(0.4, width / Math.max(1, minWidth))),
    header: hasHeaderRow,
    headerFill: firstRowFill || '#EEF4FF',
    fill: bodyFill,
    stroke: '#D9D9E0',
    textColor: '#1A1A1A',
    fontSize,
  };
}

function parseShape(shape, transform, theme, placeholder = null) {
  const spPr = first(shape, 'spPr');
  const xfrm = readXfrm(spPr) || placeholder?.xfrm || null;
  const isConnector = shape.localName === 'cxnSp';
  if (!xfrm) return null;
  const rect = transform(xfrm);
  if (rect.w < 0.5 && rect.h < 0.5) return null;

  let fill = parseFill(spPr, theme);
  if (!fill.color && !fill.none && placeholder?.fill?.color) {
    fill = { ...placeholder.fill, none: false };
  }
  const line = parseLineStyle(spPr, theme);
  const geometry = first(spPr, 'prstGeom')?.getAttribute('prst') || 'rect';
  const text = parseTextBody(first(shape, 'txBody'), theme, placeholder?.style || null);

  if (isConnector || geometry === 'line') {
    const startX = rect.x + (xfrm.flipH ? rect.w : 0);
    const startY = rect.y + (xfrm.flipV ? rect.h : 0);
    const endX = rect.x + (xfrm.flipH ? 0 : rect.w);
    const endY = rect.y + (xfrm.flipV ? 0 : rect.h);
    return {
      kind: 'line',
      x1: startX,
      y1: startY,
      x2: endX,
      y2: endY,
      color: line.color || '#1A1A1A',
      width: line.width,
      dash: line.dash,
      arrowStart: line.arrowStart,
      arrowEnd: line.arrowEnd || isConnector,
    };
  }

  const hasVisibleFill = Boolean(fill.color) && !fill.none;
  const mapped = GEOMETRY_MAP[geometry] || 'rect';
  if (!hasVisibleFill && !line.color && !text) return null;

  if (!hasVisibleFill && text && (mapped === 'rect' || mapped === 'round')) {
    return {
      kind: 'text',
      x: rect.x,
      y: rect.y,
      w: Math.max(24, rect.w),
      h: Math.max(16, rect.h),
      text: text.text,
      fontSize: text.fontSize,
      bold: text.bold,
      italic: text.italic,
      color: text.color || theme.dk1,
      align: text.align,
    };
  }

  return {
    kind: 'shape',
    geometry: mapped,
    x: rect.x,
    y: rect.y,
    w: Math.max(4, rect.w),
    h: Math.max(4, rect.h),
    rotation: xfrm.rotation || 0,
    fill: hasVisibleFill ? fill.color : 'transparent',
    fillGradient: hasVisibleFill && fill.gradient ? fill.gradient : null,
    stroke: line.color || (hasVisibleFill ? 'transparent' : theme.dk1),
    strokeWidth: line.color ? line.width : 0,
    text: text?.text || '',
    textColor: text?.color || '#1A1A1A',
    fontSize: text?.fontSize || 16,
    bold: Boolean(text?.bold),
    italic: Boolean(text?.italic),
    align: text?.align || 'center',
  };
}

function parsePicture(picture, transform, theme, zip, slidePath, rels) {
  const spPr = first(picture, 'spPr');
  const xfrm = readXfrm(spPr);
  if (!xfrm) return null;
  const rect = transform(xfrm);
  const blip = picture.getElementsByTagNameNS(A, 'blip')[0];
  if (!blip) return null;
  const src = imageDataUrl(zip, rels, slidePath, blip);
  if (!src) return null;
  return {
    kind: 'image',
    x: rect.x,
    y: rect.y,
    w: Math.max(2, rect.w),
    h: Math.max(2, rect.h),
    rotation: xfrm.rotation || 0,
    src,
    name: 'PPTX picture',
  };
}

function slideName(index) {
  return `PPTX Slide ${index + 1}`;
}

function parseXmlBytes(bytes, strFromU8) {
  return new DOMParser().parseFromString(strFromU8(bytes), 'application/xml');
}

function placeholderKey(ph) {
  const idx = ph?.getAttribute('idx');
  if (idx) return `idx:${idx}`;
  const type = ph?.getAttribute('type') || 'body';
  return `type:${type}`;
}

function lookupPlaceholder(ctx, ph) {
  if (!ctx.placeholders || !ph) return null;
  const type = ph.getAttribute('type') || 'body';
  const byIdx = ctx.placeholders.get(placeholderKey(ph));
  if (byIdx) return byIdx;
  if (type === 'title' || type === 'ctrTitle') {
    return ctx.placeholders.get('type:title') || ctx.placeholders.get('type:ctrTitle') || null;
  }
  return ctx.placeholders.get(`type:${type}`) || null;
}

function defRPrStyle(defRPr, theme, inherited = null) {
  if (!defRPr) return inherited;
  const size = Number(defRPr.getAttribute('sz') || 0);
  const fill = first(defRPr, 'solidFill');
  return {
    fontSize: size ? Math.max(8, Math.min(220, size * (96 / 72) / 100)) : inherited?.fontSize || 18,
    bold: defRPr.getAttribute('b') === '1' ? true : inherited?.bold || false,
    italic: defRPr.getAttribute('i') === '1' ? true : inherited?.italic || false,
    color: fill ? colorFromNode(fill, theme) : inherited?.color || null,
  };
}

function placeholderStyle(node, theme) {
  const txBody = first(node, 'txBody');
  const lst = txBody ? first(txBody, 'lstStyle') : null;
  const lvl = lst ? first(lst, 'lvl1pPr') : null;
  const def = lvl ? first(lvl, 'defRPr') : null;
  const fromList = defRPrStyle(def, theme);
  if (fromList) return fromList;

  if (txBody) {
    for (const paragraph of txBody.children) {
      if (paragraph.localName !== 'p') continue;
      const run = first(paragraph, 'r');
      const rPr = run ? first(run, 'rPr') : null;
      if (rPr?.getAttribute('sz')) {
        const align = first(paragraph, 'pPr')?.getAttribute('algn');
        return {
          ...runStyle(paragraph, theme),
          align: align === 'ctr' ? 'center' : align === 'r' ? 'right' : 'left',
        };
      }
    }
  }
  return null;
}

function masterStyles(doc, theme) {
  const txStyles = doc ? doc.getElementsByTagNameNS(P, 'txStyles')[0] : null;
  if (!txStyles) return {};
  const read = (name) => {
    const style = first(txStyles, name);
    const lvl = style ? first(style, 'lvl1pPr') : null;
    return defRPrStyle(lvl ? first(lvl, 'defRPr') : null, theme);
  };
  return { title: read('titleStyle'), body: read('bodyStyle'), other: read('otherStyle') };
}

function walkTree(container, transform, ctx) {
  const output = [];
  for (const node of container.children || []) {
    const local = node.localName;
    if (local === 'sp' || local === 'cxnSp') {
      const ph = node.getElementsByTagNameNS(P, 'ph')[0];
      if (ph && ctx.skipPlaceholders) continue;
      let fallback = ph ? lookupPlaceholder(ctx, ph) : null;
      if (ph) {
        const type = ph.getAttribute('type') || 'body';
        const master = ctx.masterStyles
          ? (type === 'title' || type === 'ctrTitle' ? ctx.masterStyles.title : ctx.masterStyles.body)
          : null;
        fallback = {
          xfrm: fallback?.xfrm || null,
          fill: fallback?.fill || null,
          style: fallback?.style || master || null,
        };
      }
      const shape = parseShape(node, transform, ctx.theme, fallback);
      if (shape) output.push(shape);
    } else if (local === 'pic') {
      const picture = parsePicture(node, transform, ctx.theme, ctx.zip, ctx.slidePath, ctx.rels);
      if (picture) output.push(picture);
    } else if (local === 'graphicFrame') {
      const xfrmNode = first(node, 'xfrm');
      const xfrm = xfrmNode
        ? (() => {
            const off = first(xfrmNode, 'off');
            const ext = first(xfrmNode, 'ext');
            if (!off || !ext) return null;
            return {
              x: px(off.getAttribute('x')),
              y: px(off.getAttribute('y')),
              w: px(ext.getAttribute('cx')),
              h: px(ext.getAttribute('cy')),
              rotation: 0,
              flipH: false,
              flipV: false,
            };
          })()
        : null;
      if (!xfrm) continue;
      const rect = transform(xfrm);
      const graphicData = node.getElementsByTagNameNS(A, 'graphicData')[0];
      const uri = graphicData?.getAttribute('uri') || '';

      if (/\/chart$/i.test(uri)) {
        const chartNode = graphicData.getElementsByTagNameNS(C, 'chart')[0];
        const rel = chartNode ? ctx.rels.get(relAttr(chartNode, 'id')) : null;
        const chartPath = rel && !rel.external ? normalizeTarget(ctx.slidePath, rel.target) : null;
        const bytes = chartPath ? ctx.zip[chartPath] : null;
        if (bytes) {
          const chart = renderChartImage(parseXmlBytes(bytes, ctx.strFromU8), ctx.theme, rect);
          if (chart) output.push(chart);
        }
        continue;
      }

      if (/\/diagram$/i.test(uri)) {
        const relIds = node.getElementsByTagNameNS(DGM, 'relIds')[0];
        const rel = relIds ? ctx.rels.get(relAttr(relIds, 'dm')) : null;
        const dataPath = rel && !rel.external ? normalizeTarget(ctx.slidePath, rel.target) : null;
        const bytes = dataPath ? ctx.zip[dataPath] : null;
        if (bytes) {
          const texts = smartArtTexts(parseXmlBytes(bytes, ctx.strFromU8));
          const art = texts.length ? renderSmartArtImage(texts, rect, ctx.theme) : null;
          if (art) output.push(art);
        }
        continue;
      }

      const table = parseTable(node, rect, ctx.theme);
      if (table) output.push(table);
    } else if (local === 'grpSp') {
      const grpPr = first(node, 'grpSpPr');
      const xfrm = readXfrm(grpPr);
      if (!xfrm) {
        output.push(...walkTree(node, transform, ctx));
        continue;
      }
      const xfrmNode = first(grpPr, 'xfrm');
      const chOff = first(xfrmNode, 'chOff');
      const chExt = first(xfrmNode, 'chExt');
      const outer = transform(xfrm);
      const childX = px(chOff?.getAttribute('x'));
      const childY = px(chOff?.getAttribute('y'));
      const childW = px(chExt?.getAttribute('cx'));
      const childH = px(chExt?.getAttribute('cy'));
      const scaleX = childW ? outer.w / childW : 1;
      const scaleY = childH ? outer.h / childH : 1;
      const groupTransform = (childXfrm) => ({
        x: outer.x + (childXfrm.x - childX) * scaleX,
        y: outer.y + (childXfrm.y - childY) * scaleY,
        w: childXfrm.w * scaleX,
        h: childXfrm.h * scaleY,
        rotation: (childXfrm.rotation || 0) + (outer.rotation || 0),
        flipH: childXfrm.flipH,
        flipV: childXfrm.flipV,
      });
      output.push(...walkTree(node, groupTransform, ctx));
    }
  }
  return output;
}

function parseSlideBackground(doc, theme) {
  const bg = doc.getElementsByTagNameNS(P, 'bg')[0] || doc.getElementsByTagNameNS(A, 'bg')[0];
  if (!bg) return null;
  const bgPr = first(bg, 'bgPr');
  if (!bgPr) return null;
  const fill = parseFill(bgPr, theme);
  return fill.color || null;
}

﻿function chartCacheValues(parent) {
  if (!parent) return [];
  const cache = parent.getElementsByTagNameNS(C, 'strCache')[0]
    || parent.getElementsByTagNameNS(C, 'numCache')[0]
    || parent.getElementsByTagNameNS(C, 'multiLvlStrCache')[0];
  if (!cache) return [];
  let points = [...cache.getElementsByTagNameNS(C, 'pt')];
  if (cache.localName === 'multiLvlStrCache') {
    const levels = [...cache.getElementsByTagNameNS(C, 'lvl')];
    const level = levels[levels.length - 1];
    if (level) points = [...level.getElementsByTagNameNS(C, 'pt')];
  }
  return points
    .sort((a, b) => Number(a.getAttribute('idx') || 0) - Number(b.getAttribute('idx') || 0))
    .map((pt) => {
      const value = pt.getElementsByTagNameNS(C, 'v')[0]
        || pt.getElementsByTagNameNS('*', 'v')[0];
      return value?.textContent || '';
    });
}

function chartSeries(chartNode, theme) {
  const series = [];
  for (const ser of chartNode.children) {
    if (ser.localName !== 'ser') continue;
    const name = chartCacheValues(first(ser, 'tx'))[0] || `Series ${series.length + 1}`;
    const catValues = chartCacheValues(first(ser, 'cat'));
    const xValues = catValues.length ? catValues : chartCacheValues(first(ser, 'xVal'));
    const valValues = chartCacheValues(first(ser, 'val'));
    const yValues = valValues.length ? valValues : chartCacheValues(first(ser, 'yVal'));
    const values = yValues.map((value) => Number(value)).filter((value) => Number.isFinite(value));
    if (!values.length) continue;
    const fill = parseFill(first(ser, 'spPr'), theme);
    series.push({
      name,
      categories: xValues,
      values,
      color: fill.color || null,
    });
  }
  return series;
}

function renderChartImage(chartDoc, theme, rect) {
  const plotArea = chartDoc.getElementsByTagNameNS(C, 'plotArea')[0];
  if (!plotArea) return null;
  const chartNode = ['barChart', 'lineChart', 'areaChart', 'pieChart', 'doughnutChart', 'scatterChart']
    .map((name) => plotArea.getElementsByTagNameNS(C, name)[0])
    .find(Boolean);
  if (!chartNode) return null;
  const series = chartSeries(chartNode, theme).slice(0, 12);
  if (!series.length) return null;

  const titleNode = chartDoc.getElementsByTagNameNS(C, 'title')[0];
  const title = titleNode
    ? [...titleNode.getElementsByTagNameNS(A, 't')].map((node) => node.textContent || '').join('').trim()
    : '';
  const type = chartNode.localName;
  const pie = type === 'pieChart' || type === 'doughnutChart';

  const width = Math.max(320, Math.min(1800, Math.round(rect.w * 1.5)));
  const height = Math.max(200, Math.min(1400, Math.round(rect.h * 1.5)));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const scale = Math.min(width / Math.max(1, rect.w), height / Math.max(1, rect.h));
  ctx.scale(scale, scale);
  const w = rect.w;
  const h = rect.h;

  const palette = ['#4472C4', '#ED7D31', '#A5A5A5', '#FFC000', '#5B9BD5', '#70AD47', '#264478', '#9E480E'];
  const dark = theme.dk1;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#E1E1E8';
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, w - 1, h - 1);

  const titleFont = Math.max(10, Math.min(20, h * 0.055));
  let top = 10;
  if (title) {
    ctx.fillStyle = dark;
    ctx.font = `600 ${titleFont}px "Segoe UI", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(title, w / 2, top);
    top += titleFont + 10;
  }

  const legendH = series.length > 1 ? Math.max(16, Math.min(26, h * 0.06)) : 0;
  const bottom = h - legendH - 30;
  const left = pie ? 12 : Math.min(52, w * 0.14);
  const right = w - 14;

  if (pie) {
    const total = series.reduce((sum, item) => sum + item.values.reduce((a, b) => a + Math.max(0, b), 0), 0);
    const cx = (left + right) / 2;
    const cy = (top + bottom) / 2;
    const radius = Math.max(10, Math.min((right - left) / 2, (bottom - top) / 2) * 0.86);
    const inner = type === 'doughnutChart' ? radius * 0.52 : 0;
    const slices = [];
    series.forEach((item, seriesIndex) => item.values.forEach((value, index) => {
      if (value > 0) {
        slices.push({
          value,
          color: series.length > 1
            ? item.color || palette[seriesIndex % palette.length]
            : palette[slices.length % palette.length],
          label: item.categories[index] || '',
        });
      }
    }));
    let angle = -Math.PI / 2;
    slices.forEach((slice, index) => {
      const sweep = total > 0 ? (slice.value / total) * Math.PI * 2 : 0;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, radius, angle, angle + sweep);
      ctx.closePath();
      ctx.fillStyle = slice.color || palette[index % palette.length];
      ctx.fill();
      angle += sweep;
    });
    if (inner > 0) {
      ctx.beginPath();
      ctx.arc(cx, cy, inner, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
    }
    return canvasToImage(canvas, rect, 'PPTX chart');
  }

  const maxValue = Math.max(1, ...series.flatMap((item) => item.values.map((value) => Math.max(0, value))));
  const plotTop = top + 6;
  const plotBottom = bottom;
  const plotLeft = left;
  const plotRight = right;

  ctx.strokeStyle = 'rgba(5,0,56,0.12)';
  ctx.fillStyle = 'rgba(5,0,56,0.62)';
  ctx.font = `${Math.max(7, Math.min(11, h * 0.035))}px "Segoe UI", sans-serif`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let step = 0; step <= 4; step += 1) {
    const y = plotBottom - ((plotBottom - plotTop) * step) / 4;
    ctx.beginPath();
    ctx.moveTo(plotLeft, y);
    ctx.lineTo(plotRight, y);
    ctx.stroke();
    ctx.fillText(String(Math.round((maxValue * step) / 4)), plotLeft - 5, y);
  }

  const categories = series[0].categories.length
    ? series[0].categories
    : series[0].values.map((_, index) => String(index + 1));
  const count = Math.max(1, categories.length);
  const slot = (plotRight - plotLeft) / count;
  const groupPad = slot * 0.18;
  const barSlot = (slot - groupPad * 2) / series.length;

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillStyle = 'rgba(5,0,56,0.62)';
  categories.forEach((label, index) => {
    const text = String(label);
    const maxWidth = Math.max(12, slot - 4);
    if (ctx.measureText(text).width > maxWidth) {
      let trimmed = text;
      while (trimmed.length > 2 && ctx.measureText(`${trimmed}…`).width > maxWidth) trimmed = trimmed.slice(0, -1);
      ctx.fillText(`${trimmed}…`, plotLeft + slot * (index + 0.5), plotBottom + 6);
    } else {
      ctx.fillText(text, plotLeft + slot * (index + 0.5), plotBottom + 6);
    }
  });

  if (type === 'barChart') {
    series.forEach((item, seriesIndex) => {
      const color = item.color || palette[seriesIndex % palette.length];
      item.values.forEach((value, index) => {
        const barH = (Math.max(0, value) / maxValue) * (plotBottom - plotTop);
        const x = plotLeft + slot * index + groupPad + barSlot * seriesIndex;
        ctx.fillStyle = color;
        ctx.fillRect(x, plotBottom - barH, Math.max(2, barSlot - 2), barH);
      });
    });
  } else {
    series.forEach((item, seriesIndex) => {
      const color = item.color || palette[seriesIndex % palette.length];
      const points = item.values.map((value, index) => ({
        x: plotLeft + slot * (index + 0.5),
        y: plotBottom - (Math.max(0, value) / maxValue) * (plotBottom - plotTop),
      }));
      if (type === 'areaChart') {
        ctx.fillStyle = `${color}33`;
        ctx.beginPath();
        ctx.moveTo(points[0]?.x ?? plotLeft, plotBottom);
        points.forEach((point) => ctx.lineTo(point.x, point.y));
        ctx.lineTo(points[points.length - 1]?.x ?? plotRight, plotBottom);
        ctx.closePath();
        ctx.fill();
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      points.forEach((point, index) => {
        if (index === 0) ctx.moveTo(point.x, point.y);
        else ctx.lineTo(point.x, point.y);
      });
      ctx.stroke();
      ctx.fillStyle = color;
      points.forEach((point) => {
        ctx.beginPath();
        ctx.arc(point.x, point.y, 3, 0, Math.PI * 2);
        ctx.fill();
      });
    });
  }

  if (legendH) {
    let x = plotLeft;
    const y = h - legendH / 2;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    series.forEach((item, index) => {
      const color = item.color || palette[index % palette.length];
      ctx.fillStyle = color;
      ctx.fillRect(x, y - 5, 10, 10);
      ctx.fillStyle = dark;
      const label = item.name;
      ctx.fillText(label, x + 14, y);
      x += 14 + ctx.measureText(label).width + 18;
    });
  }

  return canvasToImage(canvas, rect, 'PPTX chart');
}

const identityTransform = (xfrm) => ({
  x: xfrm.x,
  y: xfrm.y,
  w: xfrm.w,
  h: xfrm.h,
  rotation: xfrm.rotation || 0,
  flipH: xfrm.flipH,
  flipV: xfrm.flipV,
});

function parsePlaceholders(tree, theme) {
  const placeholders = new Map();
  if (!tree) return placeholders;
  for (const node of tree.children || []) {
    if (node.localName !== 'sp') continue;
    const ph = node.getElementsByTagNameNS(P, 'ph')[0];
    if (!ph) continue;
    const entry = {
      xfrm: readXfrm(first(node, 'spPr')),
      style: placeholderStyle(node, theme),
      fill: parseFill(first(node, 'spPr'), theme),
    };
    placeholders.set(placeholderKey(ph), entry);
    const type = ph.getAttribute('type');
    if (type && !placeholders.has(`type:${type}`)) placeholders.set(`type:${type}`, entry);
  }
  return placeholders;
}

function partDocument(zip, strFromU8, path) {
  const bytes = path ? zip[path] : null;
  return bytes ? parseXmlBytes(bytes, strFromU8) : null;
}

function layoutContext(zip, strFromU8, slidePath, slideRels, theme) {
  const empty = { placeholders: new Map(), decorations: [], background: null, masterStyles: {} };
  const rel = [...slideRels.values()].find((item) => !item.external && /\/slideLayout$/i.test(item.type));
  if (!rel) return empty;
  const layoutPath = normalizeTarget(slidePath, rel.target);
  const layoutDoc = partDocument(zip, strFromU8, layoutPath);
  if (!layoutDoc) return empty;
  const layoutRels = parseRels(zip, strFromU8, layoutPath);
  const layoutTree = layoutDoc.getElementsByTagNameNS(P, 'spTree')[0];
  const placeholders = parsePlaceholders(layoutTree, theme);
  const layoutDecorations = layoutTree
    ? walkTree(layoutTree, identityTransform, {
        theme,
        zip,
        strFromU8,
        rels: layoutRels,
        slidePath: layoutPath,
        skipPlaceholders: true,
      })
    : [];
  let masterDecorations = [];
  let styles = {};
  let masterBackground = null;
  const masterRel = [...layoutRels.values()].find((item) => !item.external && /\/slideMaster$/i.test(item.type));
  if (masterRel) {
    const masterPath = normalizeTarget(layoutPath, masterRel.target);
    const masterDoc = partDocument(zip, strFromU8, masterPath);
    if (masterDoc) {
      const masterTree = masterDoc.getElementsByTagNameNS(P, 'spTree')[0];
      if (masterTree) {
        masterDecorations = walkTree(masterTree, identityTransform, {
          theme,
          zip,
          strFromU8,
          rels: parseRels(zip, strFromU8, masterPath),
          slidePath: masterPath,
          skipPlaceholders: true,
        });
        const masterPlaceholders = parsePlaceholders(masterTree, theme);
        for (const [key, entry] of masterPlaceholders) {
          const existing = placeholders.get(key);
          if (!existing) {
            placeholders.set(key, entry);
            continue;
          }
          existing.xfrm = existing.xfrm || entry.xfrm;
          existing.style = existing.style || entry.style;
          if (!existing.fill?.color) existing.fill = entry.fill || existing.fill;
        }
      }
      styles = masterStyles(masterDoc, theme);
      masterBackground = parseSlideBackground(masterDoc, theme);
    }
  }
  return {
    placeholders,
    decorations: [...masterDecorations, ...layoutDecorations],
    background: parseSlideBackground(layoutDoc, theme) || masterBackground,
    masterStyles: styles,
  };
}

function smartArtTexts(doc) {

  const texts = [];
  for (const pt of doc.getElementsByTagNameNS(DGM, 'pt')) {
    const values = [...pt.getElementsByTagNameNS(A, 't')].map((node) => node.textContent || '').join(' ').trim();
    if (values) texts.push(values);
  }
  return [...new Set(texts)].slice(0, 24);
}

function canvasToImage(canvas, rect, name) {
  return {
    kind: 'image',
    x: rect.x,
    y: rect.y,
    w: Math.max(4, rect.w),
    h: Math.max(4, rect.h),
    rotation: 0,
    src: canvas.toDataURL('image/png'),
    name,
  };
}

function roundedPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function renderSmartArtImage(texts, rect, theme) {
  const width = Math.max(240, Math.min(1600, Math.round(rect.w * 2)));
  const height = Math.max(120, Math.min(1200, Math.round(rect.h * 2)));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const scale = Math.min(width / Math.max(1, rect.w), height / Math.max(1, rect.h));
  ctx.scale(scale, scale);
  const w = rect.w;
  const h = rect.h;
  const cols = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(texts.length))));
  const rows = Math.max(1, Math.ceil(texts.length / cols));
  const gap = Math.min(12, Math.min(w, h) * 0.04);
  const cellW = (w - gap * (cols + 1)) / cols;
  const cellH = (h - gap * (rows + 1)) / rows;
  const palette = ['#4472C4', '#ED7D31', '#A5A5A5', '#FFC000', '#5B9BD5', '#70AD47'];
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  texts.forEach((text, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const x = gap + col * (cellW + gap);
    const y = gap + row * (cellH + gap);
    ctx.fillStyle = palette[index % palette.length];
    roundedPath(ctx, x, y, cellW, cellH, 8);
    ctx.fill();
    const fontSize = Math.max(8, Math.min(20, cellH * 0.28));
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `600 ${fontSize}px "Segoe UI", sans-serif`;
    const words = text.split(/\s+/);
    const lines = [];
    let line = '';
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > cellW - 12 && line) {
        lines.push(line);
        line = word;
      } else {
        line = test;
      }
    }
    if (line) lines.push(line);
    lines.slice(0, 4).forEach((value, i) => {
      ctx.fillText(value, x + cellW / 2, y + cellH / 2 + (i - (Math.min(4, lines.length) - 1) / 2) * fontSize * 1.2);
    });
  });
  return canvasToImage(canvas, rect, 'PPTX SmartArt');
}


/** Parse a .pptx file into slide geometry. */
export async function parsePptx(file) {
  const { unzip, strFromU8 } = await import('fflate');
  const bytes = new Uint8Array(await file.arrayBuffer());
  // fflate's async unzip parallelises decompression (and offloads large
  // entries), so big decks do not block the first frame of the import.
  const zip = await new Promise((resolve, reject) => {
    unzip(bytes, (error, output) => {
      if (error) reject(error);
      else resolve(output);
    });
  });
  const theme = parseTheme(zip, strFromU8);

  let slideW = 1280;
  let slideH = 720;
  const presentationRaw = zip['ppt/presentation.xml'];
  if (presentationRaw) {
    const doc = new DOMParser().parseFromString(strFromU8(presentationRaw), 'application/xml');
    const size = doc.getElementsByTagNameNS(P, 'sldSz')[0];
    if (size) {
      slideW = Math.max(160, px(size.getAttribute('cx')) || slideW);
      slideH = Math.max(90, px(size.getAttribute('cy')) || slideH);
    }
  }

  const presentationRels = parseRels(zip, strFromU8, 'ppt/presentation.xml');
  let slidePaths = [];
  if (presentationRaw) {
    const doc = new DOMParser().parseFromString(strFromU8(presentationRaw), 'application/xml');
    const list = doc.getElementsByTagNameNS(P, 'sldIdLst')[0];
    if (list) {
      for (const id of list.children) {
        const rel = presentationRels.get(relAttr(id, 'id'));
        if (!rel || rel.external) continue;
        const target = normalizeTarget('ppt/presentation.xml', rel.target);
        if (target && zip[target]) slidePaths.push(target);
      }
    }
  }
  if (!slidePaths.length) {
    slidePaths = Object.keys(zip)
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
      .sort((a, b) => Number(a.match(/(\d+)/)?.[1] || 0) - Number(b.match(/(\d+)/)?.[1] || 0));
  }
  if (!slidePaths.length) throw new Error('No slides found in this PPTX');

  const slides = [];
  for (let index = 0; index < slidePaths.length; index += 1) {
    const path = slidePaths[index];
    const doc = new DOMParser().parseFromString(strFromU8(zip[path]), 'application/xml');
    const rels = parseRels(zip, strFromU8, path);
    const tree = doc.getElementsByTagNameNS(P, 'spTree')[0];
    const layout = layoutContext(zip, strFromU8, path, rels, theme);
    const ctx = {
      theme,
      zip,
      strFromU8,
      rels,
      slidePath: path,
      placeholders: layout.placeholders,
      masterStyles: layout.masterStyles,
      skipPlaceholders: false,
    };
    const slideElements = tree ? walkTree(tree, identityTransform, ctx) : [];
    const elements = [...layout.decorations, ...slideElements];
    slides.push({
      name: slideName(index),
      background: parseSlideBackground(doc, theme) || layout.background || '#FFFFFF',
      elements: elements.slice(0, 220),
    });
    await nextFrame();
  }

  return { width: slideW, height: slideH, slides };
}

/* -------------------------------------------------------------------------- */
/* Legacy binary .ppt text extraction                                         */
/* -------------------------------------------------------------------------- */

const PPT_TEXT_CHARS = 0x0fa0; // TextCharsAtom (UTF-16LE)
const PPT_TEXT_BYTES = 0x0fa8; // TextBytesAtom (single-byte)

function decodeUtf16(bytes) {
  let text = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    text += String.fromCharCode(bytes[i] | (bytes[i + 1] << 8));
  }
  return text;
}

function decodeLatin1(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 1) text += String.fromCharCode(bytes[i]);
  return text;
}

const PPT_SLIDE = 0x03ee; // Slide container

function cleanPptText(value, latin = false) {
  const text = (latin ? value : value)
    .replace(/[\u0000-\u0008\u000b-\u001f]/g, (char) => (char === '\r' ? '\n' : ' '))
    .replace(/[ \t]+/g, ' ')
    .trim();
  if (!text) return '';
  if (!/[a-z0-9\u00c0-\uffff]/i.test(text)) return '';
  return text;
}

function collectPptSlides(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const slides = [];

  const walk = (start, end, sink) => {
    let offset = start;
    while (offset + 8 <= end) {
      const verInstance = view.getUint16(offset, true);
      const recVer = verInstance & 0x000f;
      const recType = view.getUint16(offset + 2, true);
      const length = view.getUint32(offset + 4, true);
      const body = offset + 8;
      if (body + length > end) break;

      if (recType === PPT_TEXT_CHARS) {
        const text = cleanPptText(decodeUtf16(bytes.subarray(body, body + length)));
        if (text) sink.push(text);
      } else if (recType === PPT_TEXT_BYTES) {
        const text = cleanPptText(decodeLatin1(bytes.subarray(body, body + length)));
        if (text) sink.push(text);
      } else if (recType === PPT_SLIDE && recVer === 0xf) {
        const slideText = [];
        walk(body, body + length, slideText);
        if (slideText.length) slides.push(slideText);
      } else if (recVer === 0xf) {
        walk(body, body + length, sink);
      }

      offset = body + length;
    }
  };

  const loose = [];
  walk(0, bytes.length, loose);
  return { slides, loose };
}

/** Extract per-slide text from a legacy binary .ppt using the compound file reader. */
export async function parseLegacyPpt(file) {
  const module = await import('cfb');
  const CFB = module.default || module;
  const container = CFB.read(new Uint8Array(await file.arrayBuffer()), { type: 'array' });
  const stream = CFB.find(container, 'PowerPoint Document');
  if (!stream || !stream.content) throw new Error('Not a PowerPoint document');
  const content = new Uint8Array(stream.content);
  const { slides, loose } = collectPptSlides(content);
  const normalised = slides
    .map((texts) => [...new Set(texts)].join('\n').slice(0, 12000))
    .filter((text) => text.trim());
  const fallback = [...new Set(loose)].join('\n').slice(0, 12000);
  if (!normalised.length && !fallback.trim()) throw new Error('No text found');
  return {
    slides: normalised.length ? normalised : [fallback],
    text: (normalised.join('\n\n') || fallback).slice(0, 20000),
  };
}
