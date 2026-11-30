/* Optional WebGL vector object renderer (experimental).

   Renders native board objects with PixiJS Graphics/Text/Sprite instead of
   rasterising the whole viewport to a Canvas2D layer. Text is still rasterised
   into GPU textures (as in every text renderer), while geometry — shapes,
   frames, lines, strokes, connectors, rotated containers — stays vector and is
   re-tessellated at the current zoom. Complex widgets (tables, polls, Kanban,
   mind maps, files, embeds, comments and rich text) are cached into per-object
   textures by the existing Canvas2D painters, which keeps their look identical.

   The renderer is optional and falls back to the Canvas2D pipeline on any
   failure. */

import { Application, Container, FillGradient, Graphics, GraphicsPath, Sprite, Text, Texture } from 'pixi.js';
import { state } from './state.js';
import {
  connectorLabelBox,
  connectorRoute,
  frameLabelRect,
  objectBounds,
  objectCenter,
  supportsRotation,
  resolveTextColor,
  TEXT_PLACEHOLDERS,
} from './board.js';
import { fitText, fontFor, fontStackFor, layoutText, measureSingleLine } from './text-layout.js';
import { getImage } from './images.js';

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const TEXTURE_TYPES = new Set(['table', 'poll', 'kanban', 'card', 'mindmap', 'file', 'embed', 'comment', 'timer']);

function colorOf(value, fallback = '#1A1A1A') {
  return typeof value === 'string' && value && value !== 'transparent' && value !== 'none' ? value : fallback;
}

function pathRecorder(path) {
  return {
    beginPath() {},
    closePath() { path.closePath(); },
    moveTo(x, y) { path.moveTo(x, y); },
    lineTo(x, y) { path.lineTo(x, y); },
    quadraticCurveTo(cx, cy, x, y) { path.quadraticCurveTo(cx, cy, x, y); },
    bezierCurveTo(c1x, c1y, c2x, c2y, x, y) { path.bezierCurveTo(c1x, c1y, c2x, c2y, x, y); },
    arc(x, y, r, start, end, ccw) { path.arc(x, y, r, start, end, Boolean(ccw)); },
    arcTo(x1, y1, x2, y2, r) { path.arcTo(x1, y1, x2, y2, r); },
    rect(x, y, w, h) { path.rect(x, y, w, h); },
    roundRect(x, y, w, h, r) { path.roundRect(x, y, w, h, r || 0); },
    ellipse(cx, cy, rx, ry) { path.ellipse(cx, cy, Math.abs(rx), Math.abs(ry)); },
    clip() {}, save() {}, restore() {}, fill() {}, stroke() {},
  };
}

/* Copied shape geometry from the Canvas2D renderer, replayed into a Pixi path. */
function buildShapePath(shape) {
  const path = new GraphicsPath();
  const g = pathRecorder(path);
  const { x, y, w, h, kind } = shape;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const rx = w / 2;
  const ry = h / 2;
  const polygon = (points) => {
    g.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i += 1) g.lineTo(points[i].x, points[i].y);
    g.closePath();
  };
  const regular = (sides) => {
    const points = [];
    for (let i = 0; i < sides; i += 1) {
      const angle = -Math.PI / 2 + (i * Math.PI * 2) / sides;
      points.push({ x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry });
    }
    polygon(points);
  };

  switch (kind) {
    case 'round':
      g.roundRect(x, y, w, h, Math.min(18, w / 4, h / 4));
      break;
    case 'ellipse':
      g.ellipse(cx, cy, Math.abs(rx), Math.abs(ry), 0, 0, Math.PI * 2);
      break;
    case 'triangle':
      polygon([{ x: cx, y }, { x: x + w, y: y + h }, { x, y: y + h }]);
      break;
    case 'diamond':
      polygon([{ x: cx, y }, { x: x + w, y: cy }, { x: cx, y: y + h }, { x, y: cy }]);
      break;
    case 'star': {
      const points = [];
      const inner = 0.45;
      for (let i = 0; i < 10; i += 1) {
        const angle = -Math.PI / 2 + (i * Math.PI) / 5;
        const radius = i % 2 === 0 ? 1 : inner;
        points.push({ x: cx + Math.cos(angle) * rx * radius, y: cy + Math.sin(angle) * ry * radius });
      }
      polygon(points);
      break;
    }
    case 'pentagon':
      regular(5);
      break;
    case 'hexagon':
      regular(6);
      break;
    case 'octagon':
      regular(8);
      break;
    case 'parallelogram':
      polygon([
        { x: x + w * 0.22, y },
        { x: x + w, y },
        { x: x + w * 0.78, y: y + h },
        { x, y: y + h },
      ]);
      break;
    case 'trapezoid':
      polygon([
        { x: x + w * 0.18, y },
        { x: x + w * 0.82, y },
        { x: x + w, y: y + h },
        { x, y: y + h },
      ]);
      break;
    case 'pill':
      g.roundRect(x, y, w, h, Math.min(w, h) / 2);
      break;
    case 'speech':
      g.roundRect(x, y, w, h * 0.78, Math.min(16, w / 5));
      g.moveTo(x + w * 0.28, y + h * 0.78);
      g.lineTo(x + w * 0.22, y + h);
      g.lineTo(x + w * 0.46, y + h * 0.78);
      g.closePath();
      break;
    case 'cylinder': {
      const eh = Math.min(h * 0.22, 26);
      g.ellipse(cx, y + eh / 2, rx, eh / 2);
      g.rect(x, y + eh / 2, w, h - eh);
      g.ellipse(cx, y + h - eh / 2, rx, eh / 2);
      break;
    }
    case 'cloud': {
      g.ellipse(cx, cy + h * 0.08, rx * 0.92, ry * 0.62);
      g.ellipse(x + w * 0.34, cy - ry * 0.35, rx * 0.36, ry * 0.4);
      g.ellipse(x + w * 0.66, cy - ry * 0.3, rx * 0.36, ry * 0.44);
      break;
    }
    case 'cross': {
      const ax = w * 0.32;
      const ay = h * 0.32;
      polygon([
        { x: x + ax, y },
        { x: x + w - ax, y },
        { x: x + w - ax, y: y + ay },
        { x: x + w, y: y + ay },
        { x: x + w, y: y + h - ay },
        { x: x + w - ax, y: y + h - ay },
        { x: x + w - ax, y: y + h },
        { x: x + ax, y: y + h },
        { x: x + ax, y: y + h - ay },
        { x, y: y + h - ay },
        { x, y: y + ay },
        { x: x + ax, y: y + ay },
      ]);
      break;
    }
    case 'chevron':
      polygon([
        { x, y },
        { x: x + w * 0.72, y },
        { x: x + w, y: cy },
        { x: x + w * 0.72, y: y + h },
        { x, y: y + h },
        { x: x + w * 0.28, y: cy },
      ]);
      break;
    case 'document':
      g.rect(x, y, w, h);
      g.moveTo(x + w * 0.6, y + h);
      g.quadraticCurveTo(x + w * 0.8, y + h * 0.84, x + w, y + h * 0.94);
      break;
    case 'brace':
      g.roundRect(x, y, w * 0.16, h, Math.min(10, w / 8));
      g.roundRect(x + w * 0.84, y, w * 0.16, h, Math.min(10, w / 8));
      break;
    case 'banner':
      polygon([
        { x: x + w * 0.12, y },
        { x: x + w * 0.88, y },
        { x: x + w, y: y + h * 0.16 },
        { x: x + w * 0.88, y: y + h * 0.32 },
        { x: x + w, y: y + h * 0.48 },
        { x: x + w * 0.88, y: y + h * 0.64 },
        { x: x + w, y: y + h * 0.8 },
        { x: x + w * 0.88, y: y + h * 0.96 },
        { x: x + w * 0.12, y: y + h },
        { x, y: y + h * 0.84 },
        { x: x + w * 0.12, y: y + h * 0.68 },
        { x, y: y + h * 0.52 },
        { x: x + w * 0.12, y: y + h * 0.36 },
        { x, y: y + h * 0.2 },
        { x: x + w * 0.12, y: y + h * 0.04 },
      ]);
      break;
    case 'note':
      g.rect(x, y, w, h);
      g.moveTo(x + w * 0.76, y + h);
      g.lineTo(x + w, y + h * 0.76);
      g.lineTo(x + w, y + h);
      g.closePath();
      break;
    case 'heart':
      g.moveTo(cx, y + h * 0.92);
      g.bezierCurveTo(x - w * 0.1, y + h * 0.5, x + w * 0.12, y - h * 0.05, cx, y + h * 0.24);
      g.bezierCurveTo(x + w * 0.88, y - h * 0.05, x + w * 1.1, y + h * 0.5, cx, y + h * 0.92);
      g.closePath();
      break;
    case 'shield':
      polygon([
        { x: cx, y },
        { x: x + w, y: y + h * 0.18 },
        { x: x + w * 0.86, y: y + h * 0.62 },
        { x: cx, y: y + h },
        { x: x + w * 0.14, y: y + h * 0.62 },
        { x, y: y + h * 0.18 },
      ]);
      break;
    case 'lightning':
      polygon([
        { x: x + w * 0.58, y },
        { x: x + w * 0.2, y: y + h * 0.56 },
        { x: x + w * 0.48, y: y + h * 0.56 },
        { x: x + w * 0.38, y: y + h },
        { x: x + w * 0.82, y: y + h * 0.4 },
        { x: x + w * 0.54, y: y + h * 0.4 },
        { x: x + w * 0.72, y },
      ]);
      break;
    case 'block-arrow-right':
      polygon([
        { x, y: y + h * 0.28 },
        { x: x + w * 0.58, y: y + h * 0.28 },
        { x: x + w * 0.58, y },
        { x: x + w, y: cy },
        { x: x + w * 0.58, y: y + h },
        { x: x + w * 0.58, y: y + h * 0.72 },
        { x, y: y + h * 0.72 },
      ]);
      break;
    case 'block-arrow-left':
      polygon([
        { x: x + w, y: y + h * 0.28 },
        { x: x + w * 0.42, y: y + h * 0.28 },
        { x: x + w * 0.42, y },
        { x, y: cy },
        { x: x + w * 0.42, y: y + h },
        { x: x + w * 0.42, y: y + h * 0.72 },
        { x: x + w, y: y + h * 0.72 },
      ]);
      break;
    case 'double-arrow':
      polygon([
        { x, y: cy },
        { x: x + w * 0.22, y },
        { x: x + w * 0.22, y: y + h * 0.3 },
        { x: x + w * 0.78, y: y + h * 0.3 },
        { x: x + w * 0.78, y },
        { x: x + w, y: cy },
        { x: x + w * 0.78, y: y + h },
        { x: x + w * 0.78, y: y + h * 0.7 },
        { x: x + w * 0.22, y: y + h * 0.7 },
        { x: x + w * 0.22, y: y + h },
      ]);
      break;
    case 'arrow':
      polygon([
        { x: x + w * 0.42, y },
        { x: x + w * 0.72, y },
        { x: x + w, y: cy },
        { x: x + w * 0.72, y: y + h },
        { x: x + w * 0.42, y: y + h },
        { x: x + w * 0.58, y: cy },
      ]);
      break;
    case 'line':
      g.moveTo(x, cy);
      g.lineTo(x + w, cy);
      break;
    default:
      g.rect(x, y, w, h);
      break;
  }
  return path;
}

const TEXT_MIN_ZOOM = 0.22;
let activeTextMinZoom = TEXT_MIN_ZOOM;

function zoomBucket(zoom) {
  return Math.max(0.5, Math.round(zoom * 2) / 2);
}

function textResolution(zoom) {
  return clamp((window.devicePixelRatio || 1) * zoomBucket(zoom), 1, 3);
}

function pixiText(lines, { fontSize, lineHeight, fill, align, bold, italic, family, resolution }) {
  return new Text({
    text: lines.join('\n'),
    resolution,
    style: {
      fontFamily: fontStackFor(family || 'sans'),
      fontSize,
      fill: fill || '#1A1A1A',
      align: align || 'left',
      fontWeight: bold ? '700' : '400',
      fontStyle: italic ? 'italic' : 'normal',
      lineHeight: lineHeight || fontSize * 1.35,
      padding: 2,
      wordWrap: false,
    },
  });
}

function placeText(node, box, align, valign, height) {
  const y = valign === 'middle' ? box.y + (box.h - height) / 2 : box.y;
  if (align === 'center') {
    node.anchor.set(0.5, 0);
    node.position.set(box.x + box.w / 2, y);
  } else if (align === 'right') {
    node.anchor.set(1, 0);
    node.position.set(box.x + box.w, y);
  } else {
    node.anchor.set(0, 0);
    node.position.set(box.x, y);
  }
}

function buildStickyNode(sticky, zoom) {
  const node = new Container();
  const { x, y, w, h } = sticky;
  const body = new Graphics();
  body.roundRect(x, y + 3, w, h, 3).fill({ color: '#050038', alpha: 0.09 });
  body.roundRect(x, y, w, h, 3).fill(colorOf(sticky.fill, '#FFED75'));
  body.roundRect(x, y, w, h, 3).stroke({ width: 1 / zoomBucket(zoom), color: '#050038', alpha: 0.055 });
  node.addChild(body);

  if (state.editingId === sticky.id || zoom < activeTextMinZoom) return node;
  const placeholder = !sticky.text && !sticky.rich;
  const fit = fitText(sticky.text || (placeholder ? TEXT_PLACEHOLDERS.sticky : ''), Math.max(20, w - 32), Math.max(20, h - 32), {
    fontSize: sticky.fontSize || 16,
    bold: Boolean(sticky.bold),
    italic: Boolean(sticky.italic),
    family: sticky.fontFamily || 'sans',
    lineHeightRatio: sticky.lineHeight || 1.35,
  });
  const label = pixiText(fit.lines, {
    fontSize: fit.fontSize,
    lineHeight: fit.lineHeight,
    fill: placeholder ? 'rgba(5, 0, 56, 0.34)' : colorOf(sticky.textColor),
    align: sticky.align || 'center',
    bold: sticky.bold,
    italic: sticky.italic,
    family: sticky.fontFamily,
    resolution: textResolution(zoom),
  });
  placeText(label, { x: x + 16, y: y + 16, w: w - 32, h: h - 32 }, sticky.align || 'center', 'middle', label.height);
  node.addChild(label);

  if (Array.isArray(sticky.tags) && sticky.tags.length) {
    const dark = state.settings.theme === 'dark';
    const font = fontFor({ fontSize: 9, bold: true });
    const resolution = textResolution(zoom);
    let tx = x + 9;
    const ty = y + h - 16;
    for (const tag of sticky.tags.slice(0, 3)) {
      const width = measureSingleLine(tag, font) + 10;
      if (tx + width > x + w - 8) break;
      const chip = new Graphics();
      chip
        .roundRect(tx, ty - 8, width, 15, 4)
        .fill({ color: dark ? '#FFFFFF' : '#050038', alpha: dark ? 0.14 : 0.09 });
      node.addChild(chip);
      const tagText = new Text({
        text: tag,
        resolution,
        style: {
          fontFamily: fontStackFor('sans'),
          fontSize: 9,
          fontWeight: '700',
          fill: dark ? 'rgba(255,255,255,0.78)' : 'rgba(5,0,56,0.68)',
        },
      });
      tagText.position.set(tx + 5, ty - 7);
      node.addChild(tagText);
      tx += width + 4;
    }
  }
  return node;
}

function buildTextNode(obj, zoom) {
  if (state.editingId === obj.id || zoom < activeTextMinZoom) return null;
  const placeholder = !obj.text && !obj.rich;
  const node = new Container();
  const dark = state.settings.theme === 'dark';
  const color = resolveTextColor(obj, dark);
  const width = Math.max(20, obj.w - 12);
  const font = fontFor({
    fontSize: obj.fontSize || 20,
    bold: Boolean(obj.bold),
    italic: Boolean(obj.italic),
    family: obj.fontFamily || 'sans',
  });
  const text = obj.text || (placeholder ? TEXT_PLACEHOLDERS.text : '');
  const layout = layoutText(text, width, font, obj.fontSize || 20, obj.lineHeight || 1.35);
  const label = pixiText(layout.lines, {
    fontSize: obj.fontSize || 20,
    lineHeight: layout.lineHeight,
    fill: color,
    align: obj.align || 'left',
    bold: obj.bold,
    italic: obj.italic,
    family: obj.fontFamily,
    resolution: textResolution(zoom),
  });
  if (placeholder) label.alpha = 0.34;
  placeText(label, { x: obj.x + 6, y: obj.y + 6, w: width, h: layout.height }, obj.align || 'left', 'top', layout.height);
  node.addChild(label);
  return node;
}

function buildShapeNode(shape, zoom) {
  const node = new Container();
  const path = buildShapePath(shape);
  const graphics = new Graphics();
  const gradient = shape.fillGradient?.stops?.length >= 2 ? shape.fillGradient : null;
  const hasFill = Boolean(gradient) || Boolean(shape.fill && shape.fill !== 'transparent' && shape.fill !== 'none');
  const hasStroke = shape.strokeWidth > 0 && shape.stroke && shape.stroke !== 'transparent';
  graphics.path(path);
  if (hasFill) {
    if (gradient) {
      const angle = ((gradient.angle || 0) * Math.PI) / 180;
      const cx = shape.x + shape.w / 2;
      const cy = shape.y + shape.h / 2;
      const len = Math.abs(shape.w * Math.cos(angle)) + Math.abs(shape.h * Math.sin(angle));
      const dx = (Math.cos(angle) * len) / 2;
      const dy = (Math.sin(angle) * len) / 2;
      const fill = new FillGradient({
        type: 'linear',
        textureSpace: 'global',
        start: { x: cx - dx, y: cy - dy },
        end: { x: cx + dx, y: cy + dy },
        colorStops: gradient.stops.map((stop) => ({
          offset: clamp(stop.at, 0, 1),
          color: stop.color,
        })),
      });
      graphics.fill(fill);
    } else {
      graphics.fill(shape.fill);
    }
  }
  if (hasStroke) {
    graphics.stroke({
      width: shape.strokeWidth,
      color: colorOf(shape.stroke),
      join: 'round',
      cap: 'round',
    });
  }
  node.addChild(graphics);

  const placeholder = !shape.text && !shape.rich;
  if ((shape.text || placeholder) && state.editingId !== shape.id && zoom >= activeTextMinZoom) {
    const dark = state.settings.theme === 'dark';
    const textColor = resolveTextColor(shape, dark);
    const padX = 18;
    const padY = 12;
    const maxW = Math.max(16, shape.w - padX * 2);
    const maxH = Math.max(16, shape.h - padY * 2);
    const source = shape.text || (placeholder ? TEXT_PLACEHOLDERS.shape : '');
    const fit = fitText(source, maxW, maxH, {
      fontSize: shape.fontSize || 16,
      bold: Boolean(shape.bold),
      italic: Boolean(shape.italic),
      family: shape.fontFamily || 'sans',
      lineHeightRatio: shape.lineHeight || 1.35,
    });
    const label = pixiText(fit.lines, {
      fontSize: fit.fontSize,
      lineHeight: fit.lineHeight,
      fill: textColor,
      align: shape.align || 'center',
      bold: shape.bold,
      italic: shape.italic,
      family: shape.fontFamily,
      resolution: textResolution(zoom),
    });
    if (placeholder) label.alpha = 0.34;
    placeText(
      label,
      { x: shape.x + padX, y: shape.y + padY, w: maxW, h: maxH },
      shape.align || 'center',
      'middle',
      label.height,
    );
    node.addChild(label);
  }
  return node;
}

function buildFrameBody(frame, zoom) {
  const node = new Container();
  const graphics = new Graphics();
  if (frame.fill && frame.fill !== 'transparent' && frame.fill !== 'none') {
    graphics.rect(frame.x, frame.y, frame.w, frame.h).fill(frame.fill);
  }
  graphics
    .rect(frame.x, frame.y, frame.w, frame.h)
    .stroke({ width: 1 / zoomBucket(zoom), color: state.settings.theme === 'dark' ? '#3a3a48' : '#C9C9D3' });
  node.addChild(graphics);
  return node;
}

function buildFrameLabel(frame, zoom) {
  if (zoom < 0.28) return null;
  const node = new Container();
  const rect = frameLabelRect(frame);
  const selected = state.selection.has(frame.id);
  const dark = state.settings.theme === 'dark';
  const graphics = new Graphics();
  graphics
    .roundRect(rect.x, rect.y, rect.w, rect.h, 4)
    .fill(selected ? (dark ? '#232a4d' : '#EEF1FF') : dark ? '#1c1c24' : '#FFFFFF')
    .stroke({
      width: 1 / zoomBucket(zoom),
      color: selected ? '#4262FF' : dark ? '#3a3a48' : '#E1E1E8',
    });
  node.addChild(graphics);
  const label = new Text({
    text: frame.name || 'Frame',
    resolution: textResolution(zoom),
    style: {
      fontFamily: fontStackFor('sans'),
      fontSize: 12,
      fill: selected ? (dark ? '#9db0ff' : '#4262FF') : dark ? '#b9b9c8' : '#5B5B6B',
      fontWeight: '700',
    },
  });
  label.position.set(rect.x + 9, rect.y + rect.h / 2 - 7);
  node.addChild(label);
  if (frame.rotation) {
    const c = objectCenter(frame);
    node.pivot.set(c.x, c.y);
    node.position.set(c.x, c.y);
    node.rotation = (frame.rotation * Math.PI) / 180;
  }
  return node;
}

function buildStickerNode(sticker, zoom) {
  const node = new Container();
  const size = Math.min(sticker.w, sticker.h) * 0.72;
  const label = new Text({
    text: sticker.emoji || '⭐',
    resolution: textResolution(zoom),
    style: {
      fontFamily: '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif',
      fontSize: size,
      fill: '#000000',
    },
  });
  label.anchor.set(0.5);
  label.position.set(sticker.x + sticker.w / 2, sticker.y + sticker.h / 2);
  node.addChild(label);
  return node;
}

const textureCache = new Map();

function buildImageNode(image) {
  const node = new Container();
  const entry = getImage(image.src);
  if (entry.ready && entry.img) {
    let texture = textureCache.get(image.src);
    if (!texture) {
      texture = Texture.from(entry.img);
      textureCache.set(image.src, texture);
    }
    const sprite = new Sprite(texture);
    sprite.position.set(image.x, image.y);
    sprite.width = image.w;
    sprite.height = image.h;
    node.addChild(sprite);
  } else {
    const placeholder = new Graphics();
    placeholder
      .roundRect(image.x, image.y, image.w, image.h, 6)
      .fill(entry.failed ? '#F3D6D6' : '#E9E9F0');
    node.addChild(placeholder);
  }
  return node;
}

function buildLineNode(line, zoom) {
  const node = new Container();
  const graphics = new Graphics();
  if (line.dash) {
    dashPath(graphics, [{ x: line.x1, y: line.y1 }, { x: line.x2, y: line.y2 }], { dash: 8, gap: 6 });
    graphics.stroke({
      width: line.width || 2,
      color: colorOf(line.color, '#1A1A1A'),
      cap: 'butt',
    });
  } else {
    graphics.moveTo(line.x1, line.y1).lineTo(line.x2, line.y2).stroke({
      width: line.width || 2,
      color: colorOf(line.color, '#1A1A1A'),
      cap: 'round',
    });
  }
  if (line.arrowEnd) {
    const angle = Math.atan2(line.y2 - line.y1, line.x2 - line.x1);
    const size = clamp(9 + (line.width || 2) * 2, 11, 24);
    const spread = Math.PI / 7;
    graphics
      .moveTo(line.x2, line.y2)
      .lineTo(line.x2 - size * Math.cos(angle - spread), line.y2 - size * Math.sin(angle - spread))
      .lineTo(line.x2 - size * Math.cos(angle + spread), line.y2 - size * Math.sin(angle + spread))
      .closePath()
      .fill(colorOf(line.color, '#1A1A1A'));
  }
  node.addChild(graphics);
  return node;
}

function buildStrokeNode(stroke, zoom) {
  if (!Array.isArray(stroke.points) || stroke.points.length < 2) return null;
  const graphics = new Graphics();
  const points = stroke.points;
  graphics.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i += 1) graphics.lineTo(points[i].x, points[i].y);
  graphics.stroke({
    width: stroke.width || 2,
    color: colorOf(stroke.color, '#1A1A1A'),
    alpha: stroke.opacity ?? 1,
    cap: 'round',
    join: 'round',
  });
  return graphics;
}

function dashPath(graphics, points, { dash = 8, gap = 6 } = {}) {
  let visible = true;
  let left = dash;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length < 1e-6) continue;
    const ux = (b.x - a.x) / length;
    const uy = (b.y - a.y) / length;
    let position = 0;
    while (position < length - 1e-6) {
      const step = Math.min(left, length - position);
      if (visible) {
        graphics.moveTo(a.x + ux * position, a.y + uy * position);
        graphics.lineTo(a.x + ux * (position + step), a.y + uy * (position + step));
      }
      position += step;
      left -= step;
      if (left <= 1e-6) {
        visible = !visible;
        left = visible ? dash : gap;
      }
    }
  }
}

function connectorPoints(route, steps = 48) {
  if (route.points) return route.points;
  const points = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const mt = 1 - t;
    points.push({
      x: mt * mt * mt * route.p1.x + 3 * mt * mt * t * route.c1.x + 3 * mt * t * t * route.c2.x + t * t * t * route.p2.x,
      y: mt * mt * mt * route.p1.y + 3 * mt * mt * t * route.c1.y + 3 * mt * t * t * route.c2.y + t * t * t * route.p2.y,
    });
  }
  return points;
}

function arrowHead(graphics, tip, from, color, size) {
  const angle = Math.atan2(tip.y - from.y, tip.x - from.x);
  const spread = Math.PI / 7;
  graphics
    .moveTo(tip.x, tip.y)
    .lineTo(tip.x - size * Math.cos(angle - spread), tip.y - size * Math.sin(angle - spread))
    .lineTo(tip.x - size * Math.cos(angle + spread), tip.y - size * Math.sin(angle + spread))
    .closePath()
    .fill(color);
}

function buildConnectorNode(conn, zoom) {
  const route = connectorRoute(conn);
  if (!route) return null;
  const node = new Container();
  const graphics = new Graphics();
  const color = colorOf(conn.color, '#6B6B7B');
  if (conn.dashed) {
    dashPath(graphics, connectorPoints(route), { dash: 8, gap: 7 });
    graphics.stroke({
      width: conn.width || 2,
      color,
      cap: 'butt',
    });
  } else {
    const path = new GraphicsPath();
    if (route.points) {
      path.moveTo(route.points[0].x, route.points[0].y);
      for (let i = 1; i < route.points.length; i += 1) {
        path.lineTo(route.points[i].x, route.points[i].y);
      }
    } else {
      path
        .moveTo(route.p1.x, route.p1.y)
        .bezierCurveTo(route.c1.x, route.c1.y, route.c2.x, route.c2.y, route.p2.x, route.p2.y);
    }
    graphics.path(path).stroke({
      width: conn.width || 2,
      color,
      cap: 'round',
      join: 'round',
    });
  }

  const size = clamp(9 + (conn.width || 2) * 2, 11, 24);
  if (route.points) {
    const last = route.points[route.points.length - 1];
    const prev = route.points[route.points.length - 2] || route.p1;
    const first = route.points[0];
    const next = route.points[1] || route.p2;
    if (conn.arrowEnd) arrowHead(graphics, last, prev, color, size);
    if (conn.arrowStart) arrowHead(graphics, first, next, color, size);
  } else {
    if (conn.arrowStart) arrowHead(graphics, route.p1, route.c1, color, size);
    if (conn.arrowEnd) arrowHead(graphics, route.p2, route.c2, color, size);
  }
  node.addChild(graphics);

  if (conn.label && zoom >= 0.3) {
    const box = connectorLabelBox(conn);
    if (box) {
      const dark = state.settings.theme === 'dark';
      const bg = new Graphics();
      bg.roundRect(box.x, box.y, box.w, box.h, 4)
        .fill(dark ? '#1c1c24' : '#FFFFFF')
        .stroke({ width: 1 / zoomBucket(zoom), color: dark ? '#3a3a48' : '#E1E1E8' });
      node.addChild(bg);
      const label = new Text({
        text: conn.label,
        resolution: textResolution(zoom),
        style: {
          fontFamily: fontStackFor('sans'),
          fontSize: 12,
          fill: dark ? '#d5d5e0' : '#3b3b4b',
        },
      });
      label.anchor.set(0.5, 0.5);
      label.position.set(box.x + box.w / 2, box.y + box.h / 2);
      node.addChild(label);
    }
  }
  return node;
}

function buildTextureNode(obj, zoom, paintObject) {
  if (!paintObject) return null;
  const bounds = objectBounds(obj);
  if (!bounds || bounds.w <= 0 || bounds.h <= 0) return null;
  let scale = clamp(zoom * (window.devicePixelRatio || 1), 0.75, 2.5);
  const pad = 6;
  const maxSide = 4000;
  scale = Math.min(scale, maxSide / Math.max(1, bounds.w + pad * 2), maxSide / Math.max(1, bounds.h + pad * 2));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil((bounds.w + pad * 2) * scale));
  canvas.height = Math.max(1, Math.ceil((bounds.h + pad * 2) * scale));
  const ctx = canvas.getContext('2d');
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.translate(-bounds.x + pad, -bounds.y + pad);
  paintObject(ctx, obj, zoom);
  const texture = Texture.from(canvas);
  const sprite = new Sprite(texture);
  sprite.position.set(bounds.x - pad, bounds.y - pad);
  sprite.width = bounds.w + pad * 2;
  sprite.height = bounds.h + pad * 2;
  const node = new Container();
  node.addChild(sprite);
  node.__texture = texture;
  return node;
}

const round1 = (value) => Math.round((Number(value) || 0) * 10) / 10;

function hashText(value) {
  const text = String(value || '');
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) | 0;
  return `${text.length}:${hash}`;
}

function gradientKey(gradient) {
  if (!gradient?.stops?.length) return '';
  return `${gradient.angle}:${gradient.stops.map((stop) => `${stop.at}${stop.color}`).join(',')}`;
}

function signatureOf(obj, zoom) {
  const base = `${Math.round(zoomBucket(zoom) * 2)}|${Math.round(activeTextMinZoom * 100)}|${state.settings.theme}|${state.editingId === obj.id ? 1 : 0}|${obj.hidden ? 1 : 0}|${round1(obj.x)}|${round1(obj.y)}|${round1(obj.w)}|${round1(obj.h)}|${round1(obj.rotation)}`;
  switch (obj.type) {
    case 'sticky':
      return `${base}|${hashText(obj.text)}|${hashText(obj.rich)}|${obj.fill}|${obj.textColor}|${round1(obj.fontSize)}|${obj.align}|${obj.bold ? 1 : 0}|${obj.italic ? 1 : 0}|${(obj.tags || []).join(',')}`;
    case 'text':
      return `${base}|${hashText(obj.text)}|${hashText(obj.rich)}|${obj.color}|${obj.colorCustom ? 1 : 0}|${round1(obj.fontSize)}|${obj.align}|${obj.bold ? 1 : 0}|${obj.italic ? 1 : 0}`;
    case 'shape':
      return `${base}|${obj.kind}|${obj.fill}|${gradientKey(obj.fillGradient)}|${obj.stroke}|${round1(obj.strokeWidth)}|${hashText(obj.text)}|${hashText(obj.rich)}|${obj.textColor}|${obj.textColorCustom ? 1 : 0}|${round1(obj.fontSize)}|${obj.align}|${obj.dash ? 1 : 0}`;
    case 'frame':
      return `${base}|${obj.fill}`;
    case 'sticker':
      return `${base}|${obj.emoji}`;
    case 'image': {
      const entry = getImage(obj.src);
      return `${base}|${obj.src?.length || 0}|${entry.ready ? 1 : 0}|${entry.failed ? 1 : 0}`;
    }
    case 'line':
      return `${base}|${round1(obj.x1)}|${round1(obj.y1)}|${round1(obj.x2)}|${round1(obj.y2)}|${obj.color}|${round1(obj.width)}|${obj.dash ? 1 : 0}|${obj.arrowStart ? 1 : 0}|${obj.arrowEnd ? 1 : 0}`;
    case 'stroke':
      return `${base}|${obj.points?.length || 0}|${round1(obj.points?.[obj.points.length - 1]?.x)}|${round1(obj.points?.[obj.points.length - 1]?.y)}|${obj.color}|${round1(obj.width)}|${obj.opacity}`;
    default:
      return `${base}|${JSON.stringify(obj)}`;
  }
}

export async function createVectorLayer(canvas, { paintObject } = {}) {
  if (!canvas) return null;
  const app = new Application();
  await app.init({
    canvas,
    width: 1,
    height: 1,
    backgroundAlpha: 0,
    antialias: true,
    autoDensity: true,
    autoStart: false,
    resolution: clamp(window.devicePixelRatio || 1, 1, 2),
    preference: 'webgl',
    powerPreference: 'high-performance',
  });

  const root = new Container();
  const maskRoot = new Container();
  app.stage.addChild(root);
  app.stage.addChild(maskRoot);
  const cache = new Map();
  let lastDisplay = [];
  const staleNodes = [];
  const maskCache = new Map();
  let rebuilds = 0;
  let needsSecondPass = false;

  function frameMask(frame) {
    const sig = `${frame.x}|${frame.y}|${frame.w}|${frame.h}|${frame.rotation || 0}`;
    const hit = maskCache.get(frame.id);
    if (hit && hit.sig === sig) return hit.graphics;
    if (hit) {
      try { hit.graphics.destroy(); } catch { /* ignore */ }
    }
    const graphics = new Graphics().rect(frame.x, frame.y, frame.w, frame.h).fill(0xffffff);
    maskRoot.addChild(graphics);
    if (frame.rotation) {
      const c = objectCenter(frame);
      graphics.pivot.set(c.x, c.y);
      graphics.position.set(c.x, c.y);
      graphics.rotation = (frame.rotation * Math.PI) / 180;
    }
    maskCache.set(frame.id, { sig, graphics });
    return graphics;
  }

  function destroyNode(node) {
    if (!node) return;
    if (node.__texture) {
      try { node.__texture.destroy(true); } catch { /* ignore */ }
    }
    try { node.parent?.removeChild(node); } catch { /* ignore */ }
    try { node.destroy({ children: true }); } catch { /* ignore */ }
  }

  function nodeFor(obj, zoom) {
    const sig = signatureOf(obj, zoom);
    const hit = cache.get(obj.id);
    if (hit && hit.sig === sig) return hit.node;
    if (hit) staleNodes.push(hit.node);
    rebuilds += 1;

    let node = null;
    try {
      if (obj.type === 'sticky') node = obj.rich ? buildTextureNode(obj, zoom, paintObject) : buildStickyNode(obj, zoom);
      else if (obj.type === 'text') node = obj.rich ? buildTextureNode(obj, zoom, paintObject) : buildTextNode(obj, zoom);
      else if (obj.type === 'shape') node = (obj.rich || obj.dash) ? buildTextureNode(obj, zoom, paintObject) : buildShapeNode(obj, zoom);
      else if (obj.type === 'frame') node = buildFrameBody(obj, zoom);
      else if (obj.type === 'sticker') node = buildStickerNode(obj, zoom);
      else if (obj.type === 'image') node = buildImageNode(obj);
      else if (obj.type === 'line') node = buildLineNode(obj, zoom);
      else if (obj.type === 'stroke') {
        const graphics = buildStrokeNode(obj, zoom);
        if (graphics) {
          node = new Container();
          node.addChild(graphics);
        }
      } else if (TEXTURE_TYPES.has(obj.type)) {
        node = buildTextureNode(obj, zoom, paintObject);
      } else {
        node = buildTextureNode(obj, zoom, paintObject);
      }
    } catch (error) {
      console.warn('[vector] object build failed', obj.type, error);
      node = null;
    }
    if (!node) {
      cache.delete(obj.id);
      return null;
    }
    if (supportsRotation(obj) && obj.rotation) {
      const c = objectCenter(obj);
      node.pivot.set(c.x, c.y);
      node.position.set(c.x, c.y);
      node.rotation = (obj.rotation * Math.PI) / 180;
    }
    cache.set(obj.id, { sig, node });
    return node;
  }

  function draw({ width, height, dpr, zoom, camera, cull, textMinZoom = TEXT_MIN_ZOOM }) {
    activeTextMinZoom = textMinZoom;
    app.renderer.resolution = clamp(dpr || 1, 1, 2);
    app.renderer.resize(Math.max(1, width), Math.max(1, height));
    root.position.set(camera.x, camera.y);
    root.scale.set(zoom);
    maskRoot.position.set(camera.x, camera.y);
    maskRoot.scale.set(zoom);

    rebuilds = 0;
    staleNodes.length = 0;
    const display = [];
    let drawn = 0;
    const frameMap = new Map(
      state.objects.filter((item) => item.type === 'frame').map((item) => [item.id, item]),
    );

    const attachClip = (node, obj) => {
      if (!node) return node;
      node.mask = null;
      if (!state.settings.clipFrames || !obj.frameId) return node;
      const frame = frameMap.get(obj.frameId);
      if (!frame) return node;
      node.mask = frameMask(frame);
      return node;
    };

    const frames = state.objects
      .filter((obj) => obj.type === 'frame' && !obj.hidden)
      .sort((a, b) => frameDepth(a) - frameDepth(b));

    const visible = (bounds) => {
      if (!bounds) return false;
      if (!cull) return true;
      return !(
        bounds.x > cull.x + cull.w ||
        bounds.x + bounds.w < cull.x ||
        bounds.y > cull.y + cull.h ||
        bounds.y + bounds.h < cull.y
      );
    };

    const add = (node) => {
      if (!node) return;
      display.push(node);
      drawn += 1;
    };

    for (const frame of frames) {
      if (!visible(objectBounds(frame))) continue;
      add(attachClip(nodeFor(frame, zoom), frame));
    }

    for (const obj of state.objects) {
      if (obj.type === 'frame' || obj.hidden) continue;
      if (!visible(objectBounds(obj))) continue;
      add(attachClip(nodeFor(obj, zoom), obj));
    }

    for (const conn of state.connectors) {
      const route = connectorRoute(conn);
      if (!route) continue;
      const points = route.points || [route.p1, route.p2, route.c1, route.c2];
      const xs = points.map((p) => p.x);
      const ys = points.map((p) => p.y);
      const connBounds = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
      if (!visible(connBounds)) continue;
      const key = `conn:${conn.id}`;
      const sig = `${Math.round(zoomBucket(zoom) * 2)}|${JSON.stringify(conn)}|${state.objects
        .filter((o) => o.id === conn.from || o.id === conn.to)
        .map((o) => `${o.x},${o.y},${o.w},${o.h}`)
        .join(';')}`;
      let node = null;
      const hit = cache.get(key);
      if (hit && hit.sig === sig && hit.node) {
        node = hit.node;
      } else {
        if (hit) staleNodes.push(hit.node);
        try {
          node = buildConnectorNode(conn, zoom);
        } catch (error) {
          console.warn('[vector] connector build failed', error);
          node = null;
        }
        if (node) { cache.set(key, { sig, node }); rebuilds += 1; }
        else cache.delete(key);
      }
      add(node);
    }

    for (const frame of frames) {
      if (!visible(objectBounds(frame))) continue;
      const key = `label:${frame.id}`;
      const sig = `${Math.round(zoomBucket(zoom) * 2)}|${frame.name}|${frame.x}|${frame.y}|${frame.w}|${frame.h}|${frame.rotation || 0}|${state.selection.has(frame.id) ? 1 : 0}|${state.settings.theme}`;
      const hit = cache.get(key);
      let node = null;
      if (hit && hit.sig === sig) node = hit.node;
      else {
        if (hit) staleNodes.push(hit.node);
        try {
          node = buildFrameLabel(frame, zoom);
        } catch (error) {
          node = null;
        }
        if (node) { cache.set(key, { sig, node }); rebuilds += 1; }
        else cache.delete(key);
      }
      add(node);
    }

    // Drop masks for frames that no longer exist.
    for (const [id, entry] of maskCache) {
      if (!state.objects.some((obj) => obj.id === id && obj.type === 'frame')) {
        try { entry.graphics.parent?.removeChild(entry.graphics); } catch { /* ignore */ }
        try { entry.graphics.destroy(); } catch { /* ignore */ }
        maskCache.delete(id);
      }
    }

    // Drop cached nodes for objects that no longer exist.
    for (const [id, entry] of cache) {
      if (id.startsWith('conn:') || id.startsWith('label:')) continue;
      if (!state.objects.some((obj) => obj.id === id)) {
        destroyNode(entry.node);
        cache.delete(id);
      }
    }

    const sameShape = display.length === lastDisplay.length
      && root.children.length === display.length;
    if (sameShape) {
      for (let i = 0; i < display.length; i += 1) {
        if (display[i] === lastDisplay[i]) continue;
        const old = i < root.children.length ? root.getChildAt(i) : null;
        if (old) root.removeChildAt(i);
        root.addChildAt(display[i], Math.min(i, root.children.length));
      }
    } else {
      root.removeChildren();
      for (const node of display) root.addChild(node);
    }
    lastDisplay = display;

    for (const node of staleNodes) destroyNode(node);
    staleNodes.length = 0;

    app.renderer.render(app.stage);
    needsSecondPass = rebuilds > 0;
    return drawn;
  }

  function resize(width, height) {
    app.renderer.resize(Math.max(1, width), Math.max(1, height));
  }

  return {
    draw,
    resize,
    app,
    cache,
    get needsSecondPass() { return needsSecondPass; },
  };
}

function frameDepth(frame) {
  let depth = 0;
  let current = frame;
  const seen = new Set();
  while (current?.frameId && !seen.has(current.frameId)) {
    seen.add(current.frameId);
    const parent = state.objects.find((obj) => obj.id === current.frameId);
    if (!parent || parent.type !== 'frame') break;
    depth += 1;
    current = parent;
  }
  return depth;
}
