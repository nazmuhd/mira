/* Import / export / clipboard / image ingestion. Everything is local: images
   are downscaled and embedded as data URLs so the board stays self-contained. */

import {
  state,
  getObject,
  selectedObjects,
  expandedLeafIds,
  topLevelId,
  setSelection,
} from './state.js';
import {
  addObject,
  createImage,
  createText,
  createShape,
  createFrame,
  createTable,
  createLine,
  objectBounds,
  selectionBounds,
  contentBounds,
  duplicateItems,
  unionBounds,
  moveObjects,
  frameChildren,
  bringSelectedToFront,
  sendSelectedToBack,
  assignFrameMembership,
  removeIds,
  normalizeBoardData,
} from './board.js';
import {
  groupsForLeaves,
  isLeafLocked,
  groupSelection,
  ungroupSelection,
  setSelectionLocked,
  setSelectionHidden,
} from './groups.js';
import { screenToWorld, fitToContent, worldToScreen, getViewportSize } from './camera.js';
import { commit } from './history.js';
import { renderBoardToCanvas, renderBoardToSvg } from './render.js';
import { preloadBoardImages } from './images.js';
import { boardPayload, replaceBoard, readBoardFile } from './persist.js';
import {
  isEditableTarget,
  hasModal,
  downloadBlob,
  slugify,
  deepClone,
  emit,
  MOD_KEY,
} from './lib.js';
import { toast } from './ui/toast.js';
import { openModal, closeModal } from './ui/menus.js';
import { jsPDF } from 'jspdf';
import ImageWorker from './image-worker.js?worker&inline';
import PdfWorker from 'pdfjs-dist/build/pdf.worker.mjs?worker&inline';
import { sanitizeRichHtml, richHtmlHasFormatting } from './rich-text.js';
import { addFilesAt } from './files.js';
import { parsePptx, parseLegacyPpt } from './pptx.js';

const nextFrame = () => new Promise((resolve) => {
  if (typeof window !== 'undefined' && window.scheduler?.yield) {
    window.scheduler.yield().then(resolve, resolve);
  } else if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => resolve());
  } else {
    setTimeout(resolve, 0);
  }
});

let pendingPoint = null;
let pendingReplaceId = null;
let boardFileHandle = null;

export function initIO() {
  const imageInput = document.getElementById('imageInput');
  const jsonInput = document.getElementById('jsonInput');

  imageInput?.addEventListener('change', async () => {
    const files = [...(imageInput.files || [])];
    imageInput.value = '';
    if (!files.length) return;
    if (pendingReplaceId) {
      const target = getObject(pendingReplaceId);
      pendingReplaceId = null;
      if (target?.type === 'image') await replaceImageWithFile(target, files[0]);
      return;
    }
    await insertImageFiles(files, pendingPoint);
    pendingPoint = null;
  });

  jsonInput?.addEventListener('change', async () => {
    const file = jsonInput.files?.[0];
    jsonInput.value = '';
    if (file) await importBoardFile(file);
  });

  // Drag & drop images
  let dragDepth = 0;
  const dropzone = document.getElementById('dropzone');
  const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes('Files');

  window.addEventListener('dragenter', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    if (dropzone) dropzone.hidden = false;
  });
  window.addEventListener('dragover', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (event) => {
    if (!hasFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0 && dropzone) dropzone.hidden = true;
  });
  window.addEventListener('drop', async (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    if (dropzone) dropzone.hidden = true;
    const files = [...(event.dataTransfer?.files || [])];
    const point = screenToWorld(event.clientX, event.clientY);
    const jsonFile = files.find(
      (file) => file.type === 'application/json' || /\.json$/i.test(file.name || ''),
    );
    if (jsonFile) {
      await importBoardFile(jsonFile);
      return;
    }
    const svgFile = files.find(
      (file) => file.type === 'image/svg+xml' || /\.svg$/i.test(file.name || ''),
    );
    if (svgFile) {
      await insertSvgFile(svgFile, point);
      return;
    }
    const pdfFile = files.find(
      (file) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name || ''),
    );
    if (pdfFile) {
      await importPdfFile(pdfFile, point);
      return;
    }
    const pptxFile = files.find(
      (file) => /\.pptx$/i.test(file.name || '') ||
        file.type === 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    );
    if (pptxFile) {
      await importPptxFile(pptxFile, point);
      return;
    }
    const pptFile = files.find((file) => /\.ppt$/i.test(file.name || ''));
    if (pptFile) {
      await importLegacyPptFile(pptFile, point);
      return;
    }
    const images = files.filter((file) => file.type.startsWith('image/'));
    if (images.length) {
      await insertImageFiles(images, point);
    }
    const others = files.filter((file) => !file.type.startsWith('image/'));
    if (others.length) {
      await addFilesAt(others, point);
    }
    if (!images.length && !others.length) {
      toast('Drop an image, SVG, board JSON or file', { type: 'error' });
    }
  });

  // Clipboard: pasted images / SVG / rich HTML / plain text
  window.addEventListener('paste', async (event) => {
    if (isEditableTarget() || hasModal()) return;
    const items = [...(event.clipboardData?.items || [])];
    const svgItem = items.find((item) => item.type === 'image/svg+xml');
    if (svgItem) {
      event.preventDefault();
      const file = svgItem.getAsFile();
      if (file) await insertSvgFile(file, state.pointer || centerWorld());
      return;
    }
    const imageItem = items.find((item) => item.type.startsWith('image/'));
    if (imageItem) {
      event.preventDefault();
      const file = imageItem.getAsFile();
      if (file) await insertImageFiles([file], state.pointer);
      return;
    }
    const fileItem = items.find((item) => item.kind === 'file');
    if (fileItem) {
      const file = fileItem.getAsFile();
      if (file && !file.type.startsWith('image/')) {
        event.preventDefault();
        await addFilesAt([file], state.pointer || centerWorld());
        return;
      }
    }
    if (!state.clipboard) {
      const html = event.clipboardData?.getData('text/html');
      if (html && html.trim()) {
        const data = htmlToBoardText(html);
        if (data.text || data.rich) {
          event.preventDefault();
          const at = state.pointer || centerWorld();
          const obj = createText(at.x, at.y, { text: data.text.slice(0, 20000) });
          obj.rich = data.rich;
          addObject(obj);
          setSelection([obj.id]);
          commit();
          return;
        }
      }
    }
    const text = event.clipboardData?.getData('text/plain');
    if (text && !state.clipboard) {
      event.preventDefault();
      const at = state.pointer || centerWorld();
      const obj = createText(at.x, at.y, { text: text.slice(0, 5000) });
      addObject(obj);
      setSelection([obj.id]);
      commit();
    }
  });
}

function htmlToBoardText(html) {
  try {
    const doc = new DOMParser().parseFromString(String(html), 'text/html');
    const blocks = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'LI', 'UL', 'OL', 'BLOCKQUOTE', 'PRE']);
    const extract = (node) => {
      if (node.nodeType === 3) return node.nodeValue || '';
      if (node.nodeType !== 1) return '';
      if (node.tagName === 'BR') return '\n';
      let out = node.tagName === 'LI' ? '• ' : '';
      for (const child of node.childNodes) out += extract(child);
      if (blocks.has(node.tagName) && out && !out.endsWith('\n')) out += '\n';
      return out;
    };
    const text = extract(doc.body).replace(/\n{3,}/g, '\n\n').trim();
    const rich = sanitizeRichHtml(doc.body.innerHTML).slice(0, 60000);
    return {
      text,
      rich: rich && richHtmlHasFormatting(rich) ? rich : '',
    };
  } catch {
    return { text: '', rich: '' };
  }
}

async function insertSvgFile(file, at) {
  try {
    const blob = file.type === 'image/svg+xml'
      ? file
      : new Blob([await file.text()], { type: 'image/svg+xml' });
    const img = await loadImageElement(blob);
    const naturalW = img.naturalWidth || img.width || 600;
    const naturalH = img.naturalHeight || img.height || 400;
    const maxDim = 1600;
    const scale = Math.min(1, maxDim / Math.max(naturalW, naturalH));
    const width = Math.max(1, Math.round(naturalW * scale));
    const height = Math.max(1, Math.round(naturalH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, width, height);
    let src = canvas.toDataURL('image/webp', 0.9);
    if (!src.startsWith('data:image/webp')) src = canvas.toDataURL('image/png');
    const point = at || centerWorld();
    const obj = createImage({
      x: point.x - width / 2,
      y: point.y - height / 2,
      w: width,
      h: height,
      src,
      name: file.name || 'SVG image',
      naturalW: width,
      naturalH: height,
    });
    addObject(obj);
    setSelection([obj.id]);
    commit();
    toast('SVG inserted', { type: 'success' });
  } catch (error) {
    console.warn('[import] could not rasterise SVG', error);
    toast('Could not insert that SVG', { type: 'error' });
  }
}

export function triggerDocumentImport() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.pdf,.ppt,.pptx,application/pdf';
  input.style.display = 'none';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.remove();
    if (!file) return;
    if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
      await importPdfFile(file, centerWorld());
    } else if (/\.pptx$/i.test(file.name)) {
      await importPptxFile(file, centerWorld());
    } else if (/\.ppt$/i.test(file.name)) {
      await importLegacyPptFile(file, centerWorld());
    } else {
      await addFilesAt([file], centerWorld());
    }
  });
  document.body.appendChild(input);
  input.click();
}

export async function importPdfFile(file, at) {
  toast('Importing PDF…');
  let worker = null;
  try {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    worker = new PdfWorker();
    pdfjs.GlobalWorkerOptions.workerPort = worker;
    const data = new Uint8Array(await file.arrayBuffer());
    const pdf = await pdfjs.getDocument({ data, useSystemFonts: true }).promise;
    const total = Math.min(pdf.numPages, 20);
    const point = at || centerWorld();
    let offsetY = 0;
    const ids = [];
    for (let number = 1; number <= total; number += 1) {
      const page = await pdf.getPage(number);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(2, 1600 / Math.max(base.width, base.height));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport, background: '#ffffff' }).promise;
      let src = canvas.toDataURL('image/webp', 0.9);
      if (!src.startsWith('data:image/webp')) src = canvas.toDataURL('image/png');
      const width = viewport.width / scale;
      const height = viewport.height / scale;
      const image = createImage({
        x: point.x - width / 2,
        y: point.y - height / 2 + offsetY,
        w: width,
        h: height,
        src,
        name: `PDF page ${number}`,
        naturalW: canvas.width,
        naturalH: canvas.height,
      });
      addObject(image);
      ids.push(image.id);
      offsetY += height + 24;
      toast(`Importing PDF page ${number} / ${total}…`, { duration: 1200 });
      await nextFrame();
    }
    setSelection(ids);
    commit();
    fitToContent({ animate: true });
    toast(`Imported ${total} PDF page${total === 1 ? '' : 's'}`, { type: 'success' });
  } catch (error) {
    console.error('[pdf] import failed', error);
    toast('Could not import that PDF', { type: 'error' });
  } finally {
    if (worker) {
      try {
        worker.terminate();
      } catch {
        /* ignore */
      }
    }
  }
}

function pptxElementToObject(element, originX, originY, frameId) {
  const x = originX + element.x;
  const y = originY + element.y;
  let obj = null;

  if (element.kind === 'shape') {
    obj = createShape(element.geometry, x, y, element.w, element.h, {
      fill: element.fill,
      fillGradient: element.fillGradient,
      stroke: element.stroke,
      strokeWidth: element.strokeWidth,
    });
    obj.text = element.text || '';
    obj.rich = '';
    obj.textColor = element.textColor;
    if (element.textColor) obj.textColorCustom = true;
    obj.fontSize = element.fontSize;
    obj.bold = Boolean(element.bold);
    obj.italic = Boolean(element.italic);
    obj.align = element.align || 'center';
    obj.rotation = element.rotation || 0;
  } else if (element.kind === 'text') {
    obj = createText(x, y, {
      text: element.text,
      w: element.w,
      color: element.color,
      fontSize: element.fontSize,
      bold: element.bold,
      italic: element.italic,
      align: element.align,
    });
    obj.lineHeight = 1.2;
    obj.rotation = element.rotation || 0;
  } else if (element.kind === 'image') {
    obj = createImage({
      x,
      y,
      w: element.w,
      h: element.h,
      src: element.src,
      name: element.name || 'PPTX picture',
    });
    obj.rotation = element.rotation || 0;
  } else if (element.kind === 'line') {
    obj = createLine(
      originX + element.x1,
      originY + element.y1,
      originX + element.x2,
      originY + element.y2,
      {
        color: element.color,
        width: element.width,
        dash: element.dash,
        arrowStart: element.arrowStart,
        arrowEnd: element.arrowEnd,
      },
    );
  } else if (element.kind === 'table') {
    obj = createTable(x + element.w / 2, y + element.h / 2, element.rows, element.cols, {
      w: element.w,
      h: element.h,
      header: false,
    });
    obj.cells = element.cells;
    obj.colWidths = element.colWidths;
    obj.header = Boolean(element.header);
    obj.headerFill = element.headerFill || obj.headerFill;
    obj.headerBold = true;
    obj.striped = false;
    obj.align = 'left';
    obj.fill = element.fill;
    obj.textColor = element.textColor;
    obj.fontSize = element.fontSize;
  }

  if (!obj) return null;
  obj.frameId = frameId;
  addObject(obj);
  return obj;
}

export async function importPptxFile(file, at) {
  if (!/\.pptx$/i.test(file.name || '')) {
    await addFilesAt([file], at);
    return;
  }
  await importPptxDeck(file, at);
}

async function importPptxDeck(file, at) {
  toast('Importing PPTX slides…');
  try {
    const deck = await parsePptx(file);
    const point = at || centerWorld();
    const gap = 90;
    const startX = point.x - deck.width / 2;
    const startY = point.y - deck.height / 2;
    const frameIds = [];
    let objectCount = 0;
    let truncated = 0;

    for (let index = 0; index < deck.slides.length; index += 1) {
      const slide = deck.slides[index];
      const frame = createFrame(
        startX,
        startY + index * (deck.height + gap),
        deck.width,
        deck.height,
        slide.name,
      );
      frame.fill = slide.background || '#FFFFFF';
      addObject(frame);
      frameIds.push(frame.id);
      for (const element of slide.elements) {
        if (pptxElementToObject(element, frame.x, frame.y, frame.id)) {
          objectCount += 1;
        } else if (element.kind === 'image') {
          truncated += 1;
        }
      }
      toast(`Importing slide ${index + 1} / ${deck.slides.length}…`, { duration: 1200 });
      await nextFrame();
    }

    setSelection(frameIds);
    commit();
    fitToContent({ animate: true });
    const note = truncated ? ` (${truncated} unsupported image${truncated === 1 ? '' : 's'} skipped)` : '';
    toast(
      `Imported ${deck.slides.length} PPTX slide${deck.slides.length === 1 ? '' : 's'} with ${objectCount} native objects${note}`,
      { type: 'success' },
    );
  } catch (error) {
    console.error('[pptx] import failed', error);
    toast('Could not read that PPTX; attaching it as a file instead', { type: 'error' });
    await addFilesAt([file], at);
  }
}

export async function importLegacyPptFile(file, at) {
  if (!/\.ppt$/i.test(file.name || '')) {
    await addFilesAt([file], at);
    return;
  }
  toast('Reading legacy PPT…');
  const point = at || centerWorld();
  try {
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    if (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
      // Some .ppt files are actually zipped OOXML presentations.
      await importPptxDeck(file, at);
      return;
    }
  } catch {
    /* continue with the binary reader */
  }
  try {
    const result = await parseLegacyPpt(file);
    const slideW = 960;
    const slideH = 720;
    const gap = 90;
    const startX = point.x - slideW / 2;
    const startY = point.y - slideH / 2;
    const frameIds = [];
    result.slides.forEach((text, index) => {
      const frame = createFrame(
        startX,
        startY + index * (slideH + gap),
        slideW,
        slideH,
        `Legacy PPT Slide ${index + 1}`,
      );
      frame.fill = '#FFFFFF';
      addObject(frame);
      frameIds.push(frame.id);
      const body = createText(frame.x + 48, frame.y + 64, {
        text,
        w: slideW - 96,
        fontSize: 16,
      });
      body.lineHeight = 1.3;
      body.frameId = frame.id;
      addObject(body);
    });
    setSelection(frameIds);
    commit();
    fitToContent({ animate: true });
    toast(
      `Imported ${result.slides.length} legacy slide${result.slides.length === 1 ? '' : 's'} as text; the original .ppt was attached`,
      { type: 'success' },
    );
    await addFilesAt([file], { x: startX + slideW + 60, y: startY });
  } catch (error) {
    console.warn('[ppt] legacy parse failed', error);
    toast('Legacy .ppt layout cannot be rendered offline; attached as a file', { type: 'error' });
    await addFilesAt([file], at);
  }
}

export function openImagePicker(at) {
  pendingReplaceId = null;
  pendingPoint = at || centerWorld();
  document.getElementById('imageInput')?.click();
}

export function replaceImagePicker(objId) {
  const obj = getObject(objId);
  if (!obj || obj.type !== 'image') return;
  pendingReplaceId = objId;
  pendingPoint = null;
  document.getElementById('imageInput')?.click();
}

function centerWorld() {
  const { w, h } = getViewportSize();
  return screenToWorld(w / 2, h / 2);
}

async function prepareImage(file) {
  const worker = getImageWorker();
  if (worker) {
    try {
      return await encodeWithWorker(worker, file);
    } catch (error) {
      console.warn('[images] worker encoding failed, using main thread', error);
    }
  }
  return prepareImageMain(file);
}

let imageWorker = null;
let imageJobId = 0;
const imageJobs = new Map();

function getImageWorker() {
  if (imageWorker) return imageWorker;
  if (typeof Worker === 'undefined') return null;
  try {
    imageWorker = new ImageWorker();
    imageWorker.addEventListener('message', (event) => {
      const { id, src, width, height, error } = event.data || {};
      const job = imageJobs.get(id);
      if (!job) return;
      imageJobs.delete(id);
      if (error) job.reject(new Error(error));
      else job.resolve({ src, width, height });
    });
    imageWorker.addEventListener('error', (event) => {
      for (const job of imageJobs.values()) job.reject(event.error || new Error('Image worker error'));
      imageJobs.clear();
      imageWorker = null;
    });
    return imageWorker;
  } catch {
    imageWorker = null;
    return null;
  }
}

function encodeWithWorker(worker, file) {
  const id = ++imageJobId;
  return new Promise((resolve, reject) => {
    imageJobs.set(id, { resolve, reject });
    worker.postMessage({ id, file });
    setTimeout(() => {
      if (!imageJobs.has(id)) return;
      imageJobs.delete(id);
      reject(new Error('Image worker timed out'));
    }, 20000);
  });
}

async function prepareImageMain(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    bitmap = await loadImageElement(file);
  }
  const maxDim = 1600;
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, width, height);
  if (typeof bitmap.close === 'function') bitmap.close();
  let src = canvas.toDataURL('image/webp', 0.87);
  if (!src.startsWith('data:image/webp')) src = canvas.toDataURL('image/jpeg', 0.88);
  return { src, width, height };
}

function loadImageElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not read image'));
    };
    img.src = url;
  });
}

export async function insertImageFiles(files, at) {
  const images = [...files].filter((file) => file.type.startsWith('image/'));
  if (!images.length) {
    toast('Only image files can be added', { type: 'error' });
    return;
  }
  const point = at || centerWorld();
  const newIds = [];
  let index = 0;

  for (const file of images) {
    try {
      const { src, width, height } = await prepareImage(file);
      const displayW = Math.max(120, Math.min(520, width));
      const displayH = Math.max(60, (displayW * height) / width);
      const obj = createImage({
        x: point.x - displayW / 2 + index * 28,
        y: point.y - displayH / 2 + index * 28,
        w: displayW,
        h: displayH,
        src,
        name: file.name || 'Image',
        naturalW: width,
        naturalH: height,
      });
      addObject(obj);
      newIds.push(obj.id);
      index += 1;
    } catch {
      toast(`Could not add ${file.name || 'image'}`, { type: 'error' });
    }
  }

  if (newIds.length) {
    setSelection(newIds);
    commit();
    toast(newIds.length === 1 ? 'Image added' : `${newIds.length} images added`, { type: 'success' });
  }
}

async function replaceImageWithFile(obj, file) {
  try {
    const { src, width, height } = await prepareImage(file);
    const center = worldToScreen(obj.x + obj.w / 2, obj.y + obj.h / 2);
    obj.src = src;
    obj.name = file.name || obj.name;
    obj.naturalW = width;
    obj.naturalH = height;
    const keepRatio = obj.w / obj.h;
    const displayW = Math.max(120, Math.min(520, width));
    obj.w = displayW;
    obj.h = Math.max(60, displayW / (width / height || keepRatio));
    const world = screenToWorld(center.x, center.y);
    obj.x = world.x - obj.w / 2;
    obj.y = world.y - obj.h / 2;
    commit();
    toast('Image replaced', { type: 'success' });
  } catch {
    toast('Could not replace that image', { type: 'error' });
  }
}

/* -------------------------------------------------------------------------- */
/* Clipboard                                                                  */
/* -------------------------------------------------------------------------- */

export function hasClipboard() {
  return Boolean(state.clipboard && state.clipboard.objects.length);
}

/** Selection + the contents of any selected frame (Miro treats frames as containers). */
function selectionWithFrameContents() {
  const ids = new Set(selectedObjects().map((obj) => obj.id));
  for (const id of [...ids]) {
    const obj = getObject(id);
    if (obj?.type === 'frame') {
      for (const child of frameChildren(obj)) ids.add(child.id);
    }
  }
  return state.objects.filter((obj) => ids.has(obj.id));
}

export function copySelection() {
  const objects = selectionWithFrameContents();
  if (!objects.length) {
    toast('Select something to copy first');
    return false;
  }
  const ids = new Set(objects.map((obj) => obj.id));
  const connectors = state.connectors.filter((conn) => ids.has(conn.from) && ids.has(conn.to));
  const groups = groupsForLeaves([...ids]);
  state.clipboard = {
    objects: deepClone(objects),
    connectors: deepClone(connectors),
    groups: deepClone(groups),
  };
  toast(objects.length === 1 ? 'Copied' : `Copied ${objects.length} objects`);
  return true;
}

export function cutSelection() {
  if (!copySelection()) return;
  if (!deleteCurrentSelection()) {
    toast('Locked objects cannot be cut');
    return;
  }
  commit();
}

export function pasteClipboard({ at = null } = {}) {
  const clip = state.clipboard;
  if (!clip || !clip.objects.length) {
    toast('Nothing to paste');
    return false;
  }
  const objects = deepClone(clip.objects);
  const connectors = deepClone(clip.connectors);
  const groups = deepClone(clip.groups || []);
  let offset = { x: 28, y: 28 };
  if (at) {
    const bbox = unionBounds(objects.map((obj) => objectBounds(obj)));
    if (bbox) {
      offset = {
        x: at.x - (bbox.x + bbox.w / 2),
        y: at.y - (bbox.y + bbox.h / 2),
      };
    }
  }
  const { copies, connCopies, groupCopies, ids } = duplicateItems(objects, connectors, offset, groups);
  state.objects.push(...copies);
  state.connectors.push(...connCopies);
  state.groups.push(...groupCopies);
  setSelection(ids);
  commit();
  return true;
}

export function duplicateSelection() {
  const objects = selectionWithFrameContents();
  if (!objects.length) {
    toast('Select something to duplicate first');
    return;
  }
  const ids = new Set(objects.map((obj) => obj.id));
  const connectors = state.connectors.filter((conn) => ids.has(conn.from) && ids.has(conn.to));
  const groups = groupsForLeaves([...ids]);
  const { copies, connCopies, groupCopies, ids: newIds } = duplicateItems(
    objects,
    connectors,
    28,
    groups,
  );
  state.objects.push(...copies);
  state.connectors.push(...connCopies);
  state.groups.push(...groupCopies);
  setSelection(newIds);
  commit();
}

export function selectAllObjects() {
  const ids = new Set();
  for (const obj of state.objects) ids.add(topLevelId(obj.id));
  setSelection([...ids]);
}

function deleteCurrentSelection() {
  const ids = expandedLeafIds(state.selection);
  for (const id of [...ids]) {
    const obj = getObject(id);
    if (obj?.type === 'frame') {
      for (const child of frameChildren(obj)) ids.add(child.id);
    }
  }
  const deletable = new Set();
  for (const id of ids) {
    if (getObject(id)) {
      if (!isLeafLocked(id)) deletable.add(id);
    } else if (state.connectors.some((conn) => conn.id === id)) {
      deletable.add(id);
    }
  }
  if (deletable.size === 0) return false;
  removeIds(deletable);
  state.selection.clear();
  state.groupScope = null;
  return true;
}

export function deleteSelectedItems() {
  if (state.selection.size === 0) return;
  if (!deleteCurrentSelection()) {
    toast('Locked objects cannot be deleted');
    return;
  }
  commit();
}

export function lockSelection(locked) {
  if (!setSelectionLocked(locked)) {
    toast('Select something first');
    return;
  }
  commit();
}

export function hideSelection(hidden) {
  if (!setSelectionHidden(hidden)) {
    toast('Select something first');
    return;
  }
  state.selection.clear();
  state.groupScope = null;
  emit('selection');
  commit();
}

export function groupSelectionAction() {
  if (!groupSelection()) {
    toast('Select at least two items to group');
    return;
  }
  commit();
}

export function ungroupSelectionAction() {
  if (!ungroupSelection()) {
    toast('Select a group to ungroup');
    return;
  }
  commit();
}

export function bringSelectionToFront() {
  bringSelectedToFront();
  commit();
}

export function sendSelectionToBack() {
  sendSelectedToBack();
  commit();
}

export function nudgeSelection(dx, dy) {
  if (state.selection.size === 0) return;
  const ids = new Set();
  for (const obj of selectedObjects()) {
    if (isLeafLocked(obj.id)) continue;
    ids.add(obj.id);
    if (obj.type === 'frame') {
      for (const child of frameChildren(obj)) ids.add(child.id);
    }
  }
  if (ids.size === 0) return;
  const objects = state.objects.filter((obj) => ids.has(obj.id));
  moveObjects(objects, dx, dy);

  const movedFrames = new Set(objects.filter((obj) => obj.type === 'frame').map((obj) => obj.id));
  for (const obj of objects) {
    if (obj.type === 'frame') continue;
    if (obj.frameId && movedFrames.has(obj.frameId)) continue;
    assignFrameMembership(obj);
  }
  commit();
}

/* -------------------------------------------------------------------------- */
/* Export / import                                                            */
/* -------------------------------------------------------------------------- */

export async function exportPNG({
  selectionOnly = false,
  format = 'png',
  transparent = false,
  padding = 48,
  maxScale = 2,
} = {}) {
  const bounds = selectionOnly ? selectionBounds() : contentBounds();
  if (!bounds) {
    toast(selectionOnly ? 'Select something to export' : 'Add something to the board first', { type: 'error' });
    return;
  }
  if (bounds.w < 1 || bounds.h < 1) {
    toast('Nothing to export yet', { type: 'error' });
    return;
  }

  const isJpeg = format === 'jpeg';
  toast(`Preparing ${isJpeg ? 'JPG' : 'PNG'}…`);
  await Promise.all([preloadBoardImages(), document.fonts?.ready.catch(() => {})]);

  const width = bounds.w + padding * 2;
  const height = bounds.h + padding * 2;
  const maxSide = 8192;
  const maxPixels = 32_000_000;
  let ratio = Math.min(maxScale, maxSide / Math.max(width, height), Math.sqrt(maxPixels / (width * height)));
  ratio = Math.max(0.4, ratio);

  try {
    const canvas = renderBoardToCanvas({
      bounds,
      pixelRatio: ratio,
      padding,
      background: '#ffffff',
      transparent: !isJpeg && transparent,
    });
    const mime = isJpeg ? 'image/jpeg' : 'image/png';
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, mime, 0.92));
    if (!blob) throw new Error('Image encoding failed');
    const suffix = selectionOnly ? '-selection' : '';
    downloadBlob(blob, `${slugify(state.board.name)}${suffix}.${isJpeg ? 'jpg' : 'png'}`);
    toast(`${isJpeg ? 'JPG' : 'PNG'} exported`, { type: 'success' });
  } catch (error) {
    console.error(error);
    toast('Could not export this board as PNG', { type: 'error' });
  }
}

export async function exportFramePNG(frameId) {
  const frame = getObject(frameId);
  if (!frame || frame.type !== 'frame') return;
  toast('Preparing frame PNG…');
  await preloadBoardImages();
  try {
    const pixelRatio = Math.min(2, 8192 / Math.max(frame.w, frame.h));
    const canvas = renderBoardToCanvas({
      bounds: { x: frame.x, y: frame.y, w: frame.w, h: frame.h },
      pixelRatio,
      padding: 0,
      background: state.board.bg,
      clipRect: { x: frame.x, y: frame.y, w: frame.w, h: frame.h },
      hideFrames: true,
    });
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('PNG encoding failed');
    downloadBlob(blob, `${slugify(state.board.name)}-${slugify(frame.name || 'frame')}.png`);
    toast('Frame PNG exported', { type: 'success' });
  } catch (error) {
    console.error(error);
    toast('Could not export this frame', { type: 'error' });
  }
}

export async function exportSVG({ selectionOnly = false } = {}) {
  const bounds = selectionOnly ? selectionBounds() : contentBounds();
  if (!bounds) {
    toast('Nothing to export yet', { type: 'error' });
    return;
  }
  toast('Preparing SVG…');
  await Promise.all([preloadBoardImages(), document.fonts?.ready.catch(() => {})]);
  const padding = 48;
  const filename = `${slugify(state.board.name)}.svg`;

  try {
    const { svg } = await renderBoardToSvg({
      bounds,
      padding,
      background: '#ffffff',
    });
    downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), filename);
    toast('SVG exported', { type: 'success' });
    return;
  } catch (error) {
    console.warn('[export] vector SVG failed, using raster fallback', error);
  }

  const width = Math.ceil(bounds.w + padding * 2);
  const height = Math.ceil(bounds.h + padding * 2);
  const canvas = renderBoardToCanvas({
    bounds,
    pixelRatio: 2,
    padding,
    background: '#ffffff',
  });
  const href = canvas.toDataURL('image/png');
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <image href="${href}" x="0" y="0" width="${width}" height="${height}" />
</svg>`;
  downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), filename);
  toast('SVG exported', { type: 'success' });
}

export async function exportPDF({ allFrames = false } = {}) {
  const frames = state.objects.filter((obj) => obj.type === 'frame' && !obj.hidden);
  let pages = [];
  if (allFrames && frames.length) {
    pages = frames.map((frame) => ({
      bounds: { x: frame.x, y: frame.y, w: frame.w, h: frame.h },
      clipRect: { x: frame.x, y: frame.y, w: frame.w, h: frame.h },
      background: state.board.bg,
    }));
  } else {
    const bounds = contentBounds();
    if (!bounds) {
      toast('Nothing to export yet', { type: 'error' });
      return;
    }
    pages = [{ bounds, clipRect: null, background: '#ffffff' }];
  }

  toast('Preparing PDF…');
  await Promise.all([preloadBoardImages(), document.fonts?.ready.catch(() => {})]);
  const filename = `${slugify(state.board.name)}${allFrames ? '-frames' : ''}.pdf`;
  const padding = allFrames ? 0 : 48;

  // Prefer true vector pages. If the SVG->PDF conversion fails for any page,
  // discard the document and fall back to a high-resolution raster PDF.
  try {
    const { svg2pdf } = await import('svg2pdf.js');
    let doc = null;
    for (const page of pages) {
      const width = Math.max(1, Math.ceil(page.bounds.w + padding * 2));
      const height = Math.max(1, Math.ceil(page.bounds.h + padding * 2));
      if (!doc) {
        doc = new jsPDF({
          orientation: width > height ? 'landscape' : 'portrait',
          unit: 'pt',
          format: [width, height],
          compress: true,
        });
      } else {
        doc.addPage([width, height], width > height ? 'landscape' : 'portrait');
      }
      const { svg } = await renderBoardToSvg({
        bounds: page.bounds,
        padding,
        background: page.background || '#ffffff',
        clipRect: page.clipRect,
        hideFrames: allFrames,
      });
      const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
      const svgEl = parsed.documentElement;
      if (!svgEl || svgEl.nodeName === 'parsererror') throw new Error('Invalid SVG page');
      const holder = document.createElement('div');
      holder.style.cssText = 'position:fixed;left:-100000px;top:0;width:0;height:0;overflow:hidden';
      holder.appendChild(svgEl);
      document.body.appendChild(holder);
      try {
        await svg2pdf(svgEl, doc, { x: 0, y: 0, width, height });
      } finally {
        holder.remove();
      }
    }
    if (doc) {
      doc.save(filename);
      toast('PDF exported', { type: 'success' });
      return;
    }
  } catch (error) {
    console.warn('[export] vector PDF failed, using raster fallback', error);
  }

  try {
    let doc = null;
    for (const page of pages) {
      const canvas = renderBoardToCanvas({
        bounds: page.bounds,
        pixelRatio: 2,
        padding,
        background: page.background || '#ffffff',
        clipRect: page.clipRect,
        hideFrames: allFrames,
      });
      const width = page.bounds.w + padding * 2;
      const height = page.bounds.h + padding * 2;
      if (!doc) {
        doc = new jsPDF({
          orientation: width > height ? 'landscape' : 'portrait',
          unit: 'pt',
          format: [width, height],
          compress: true,
        });
      } else {
        doc.addPage([width, height], width > height ? 'landscape' : 'portrait');
      }
      doc.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, width, height, undefined, 'FAST');
    }
    if (doc) {
      doc.save(filename);
      toast('PDF exported', { type: 'success' });
    }
  } catch (error) {
    console.error(error);
    toast('Could not export this board as PDF', { type: 'error' });
  }
}

export async function exportPPTX({ allFrames = true } = {}) {
  const frames = state.objects.filter((obj) => obj.type === 'frame' && !obj.hidden);
  let pages = [];
  if (allFrames && frames.length) {
    pages = frames.map((frame) => ({
      bounds: { x: frame.x, y: frame.y, w: frame.w, h: frame.h },
      clipRect: { x: frame.x, y: frame.y, w: frame.w, h: frame.h },
      background: state.board.bg,
    }));
  } else {
    const bounds = contentBounds();
    if (!bounds) {
      toast('Nothing to export yet', { type: 'error' });
      return;
    }
    pages = [{ bounds, clipRect: null, background: '#ffffff' }];
  }

  toast('Preparing PPTX…');
  await Promise.all([preloadBoardImages(), document.fonts?.ready.catch(() => {})]);
  try {
    const module = await import('pptxgenjs');
    const PptxGenJS = module.default || module;
    const pptx = new PptxGenJS();
    pptx.layout = 'LAYOUT_WIDE';
    const slideW = 13.33;
    const slideH = 7.5;
    for (const page of pages) {
      const padding = allFrames ? 0 : 48;
      const canvas = renderBoardToCanvas({
        bounds: page.bounds,
        pixelRatio: 2,
        padding,
        background: page.background || '#ffffff',
        clipRect: page.clipRect,
        hideFrames: allFrames,
      });
      const railW = page.bounds.w + padding * 2;
      const railH = page.bounds.h + padding * 2;
      const scale = Math.min(slideW / railW, slideH / railH);
      const width = railW * scale;
      const height = railH * scale;
      const slide = pptx.addSlide();
      slide.addImage({
        data: canvas.toDataURL('image/png'),
        x: (slideW - width) / 2,
        y: (slideH - height) / 2,
        w: width,
        h: height,
      });
    }
    await pptx.writeFile({ fileName: `${slugify(state.board.name)}${allFrames ? '-frames' : ''}.pptx` });
    toast('PPTX exported', { type: 'success' });
  } catch (error) {
    console.error(error);
    toast('Could not export PPTX', { type: 'error' });
  }
}

export function exportJSON() {
  const json = JSON.stringify(boardPayload(), null, 2);
  downloadBlob(new Blob([json], { type: 'application/json' }), `${slugify(state.board.name)}.json`);
  toast('Board file downloaded', { type: 'success' });
}

/* -------------------------------------------------------------------------- */
/* Encrypted board files (Web Crypto, no server)                              */
/* -------------------------------------------------------------------------- */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function base64FromBuffer(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function bufferFromBase64(text) {
  const binary = atob(String(text || ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function deriveBoardKey(password, salt, iterations = 210000) {
  const base = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export function exportEncryptedJSON() {
  if (!globalThis.crypto?.subtle) {
    toast('Encryption is not available in this browser', { type: 'error' });
    return;
  }
  openModal({
    title: 'Encrypted board export',
    subtitle: 'The file is encrypted on this device with a passphrase. There is no recovery if you forget it.',
    body: `
      <label class="embed-field">Passphrase
        <input class="search-field" type="password" data-pass autocomplete="new-password" placeholder="At least 8 characters">
      </label>
      <label class="embed-field">Confirm passphrase
        <input class="search-field" type="password" data-pass-confirm autocomplete="new-password">
      </label>
      <div class="comment-meta" data-pass-error style="color:#e5484d;min-height:16px"></div>`,
    footer: `
      <button class="btn btn-secondary" data-cancel>Cancel</button>
      <button class="btn btn-primary" data-encrypt>Encrypt &amp; download</button>`,
    onMount: (root) => {
      const pass = root.querySelector('[data-pass]');
      const confirm = root.querySelector('[data-pass-confirm]');
      const error = root.querySelector('[data-pass-error]');
      const button = root.querySelector('[data-encrypt]');
      root.querySelector('[data-cancel]')?.addEventListener('click', closeModal);
      let busy = false;
      const run = async () => {
        if (busy) return;
        const value = pass.value;
        if (value.length < 8) {
          error.textContent = 'Use at least 8 characters.';
          pass.focus();
          return;
        }
        if (value !== confirm.value) {
          error.textContent = 'Passphrases do not match.';
          confirm.focus();
          return;
        }
        busy = true;
        button.disabled = true;
        button.textContent = 'Encrypting…';
        error.textContent = '';
        try {
          const salt = crypto.getRandomValues(new Uint8Array(16));
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const key = await deriveBoardKey(value, salt);
          const encrypted = await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv },
            key,
            textEncoder.encode(JSON.stringify(boardPayload())),
          );
          const file = {
            format: 'miro-clone-encrypted',
            version: 1,
            name: state.board.name,
            createdAt: Date.now(),
            kdf: { algorithm: 'PBKDF2', hash: 'SHA-256', iterations: 210000 },
            salt: base64FromBuffer(salt),
            iv: base64FromBuffer(iv),
            data: base64FromBuffer(encrypted),
          };
          downloadBlob(
            new Blob([JSON.stringify(file)], { type: 'application/json' }),
            `${slugify(state.board.name)}.miroenc.json`,
          );
          closeModal();
          toast('Encrypted board downloaded', { type: 'success' });
        } catch (err) {
          console.error(err);
          error.textContent = 'Could not encrypt this board.';
          busy = false;
          button.disabled = false;
          button.textContent = 'Encrypt & download';
        }
      };
      button?.addEventListener('click', run);
      confirm?.addEventListener('keydown', (event) => {
        event.stopPropagation();
        if (event.key === 'Enter') {
          event.preventDefault();
          run();
        }
      });
      pass?.addEventListener('keydown', (event) => event.stopPropagation());
      requestAnimationFrame(() => pass?.focus());
    },
  });
}

function openDecryptDialog(file) {
  openModal({
    title: 'Open encrypted board',
    subtitle: 'Enter the passphrase used when this file was exported.',
    body: `
      <label class="embed-field">Passphrase
        <input class="search-field" type="password" data-pass autocomplete="current-password">
      </label>
      <div class="comment-meta" data-pass-error style="color:#e5484d;min-height:16px"></div>`,
    footer: `
      <button class="btn btn-secondary" data-cancel>Cancel</button>
      <button class="btn btn-primary" data-decrypt>Decrypt &amp; open</button>`,
    onMount: (root) => {
      const pass = root.querySelector('[data-pass]');
      const error = root.querySelector('[data-pass-error]');
      const button = root.querySelector('[data-decrypt]');
      root.querySelector('[data-cancel]')?.addEventListener('click', closeModal);
      let busy = false;
      const run = async () => {
        if (busy) return;
        if (!pass.value) {
          error.textContent = 'Enter the passphrase.';
          pass.focus();
          return;
        }
        busy = true;
        button.disabled = true;
        button.textContent = 'Decrypting…';
        error.textContent = '';
        try {
          const salt = bufferFromBase64(file.salt);
          const iv = bufferFromBase64(file.iv);
          const key = await deriveBoardKey(pass.value, salt, file.kdf?.iterations || 210000);
          const plain = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv },
            key,
            bufferFromBase64(file.data),
          );
          const data = JSON.parse(textDecoder.decode(plain));
          if (!data || !Array.isArray(data.objects)) throw new Error('Invalid board payload');
          closeModal();
          openImportDialog(data);
        } catch {
          // A wrong passphrase is an expected user error, not an app failure.
          error.textContent = 'Wrong passphrase or damaged file.';
          busy = false;
          button.disabled = false;
          button.textContent = 'Decrypt & open';
          pass.select();
        }
      };
      button?.addEventListener('click', run);
      pass?.addEventListener('keydown', (event) => {
        event.stopPropagation();
        if (event.key === 'Enter') {
          event.preventDefault();
          run();
        }
      });
      requestAnimationFrame(() => pass?.focus());
    },
  });
}

export function triggerEncryptedImport() {
  if (!globalThis.crypto?.subtle) {
    toast('Encryption is not available in this browser', { type: 'error' });
    return;
  }
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,.miroenc,application/json';
  input.style.display = 'none';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.remove();
    if (!file) return;
    try {
      const raw = JSON.parse(await file.text());
      if (raw?.format !== 'miro-clone-encrypted' || !raw.data || !raw.salt || !raw.iv) {
        throw new Error('Not an encrypted board file');
      }
      openDecryptDialog(raw);
    } catch (err) {
      console.error(err);
      toast('That is not an encrypted board file', { type: 'error' });
    }
  });
  document.body.appendChild(input);
  input.click();
}

export function exportSelectionJSON() {
  const objects = selectionWithFrameContents();
  if (!objects.length) {
    toast('Select something to export', { type: 'error' });
    return;
  }
  const ids = new Set(objects.map((obj) => obj.id));
  const data = {
    version: 1,
    name: `${state.board.name} selection`,
    objects,
    connectors: state.connectors.filter((conn) => ids.has(conn.from) && ids.has(conn.to)),
    groups: groupsForLeaves([...ids]),
  };
  downloadBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), `${slugify(state.board.name)}-selection.json`);
  toast('Selection exported', { type: 'success' });
}

export async function copyBoardJSON() {
  const json = JSON.stringify(boardPayload(), null, 2);
  try {
    await navigator.clipboard.writeText(json);
    toast('Board data copied to clipboard', { type: 'success' });
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = json;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    try {
      document.execCommand('copy');
      toast('Board data copied to clipboard', { type: 'success' });
    } catch {
      toast('Could not access the clipboard', { type: 'error' });
    }
    textarea.remove();
  }
}

export async function importBoardFile(file) {
  try {
    const data = await readBoardFile(file);
    openImportDialog(data);
  } catch (error) {
    console.error(error);
    toast('That file could not be imported', { type: 'error' });
  }
}

function openImportDialog(data) {
  openModal({
    title: 'Import board',
    subtitle: 'Choose whether to replace this board or merge the imported content into it.',
    body: `<div class="modal-sub" style="margin:0">Merge adds the imported content below your existing board. Both options are undoable with ${MOD_KEY}+Z.</div>`,
    footer: `
      <button class="btn btn-secondary" data-import-cancel>Cancel</button>
      <button class="btn btn-secondary" data-import-merge>Merge board</button>
      <button class="btn btn-primary" data-import-replace>Replace board</button>`,
    onMount: (root) => {
      let settled = false;
      const finish = (action) => {
        if (settled) return;
        settled = true;
        closeModal();
        try {
          if (action === 'merge') {
            mergeBoardData(data);
            toast('Board merged', { type: 'success' });
          } else if (action === 'replace') {
            replaceBoard(data, { undoable: true });
            fitToContent({ animate: true });
            toast('Board imported', { type: 'success' });
          }
        } catch (error) {
          console.error(error);
          toast('That file could not be imported', { type: 'error' });
        }
      };
      root.querySelector('[data-import-cancel]')?.addEventListener('click', () => finish('cancel'));
      root.querySelector('[data-import-merge]')?.addEventListener('click', () => finish('merge'));
      root.querySelector('[data-import-replace]')?.addEventListener('click', () => finish('replace'));
    },
  });
}

export function mergeBoardData(data) {
  const normalized = normalizeBoardData(data);
  if (!normalized.objects.length) {
    toast('That board file has no objects', { type: 'error' });
    return;
  }
  const bounds = unionBounds(normalized.objects.map((obj) => objectBounds(obj)));
  const current = contentBounds();
  const dx = current && bounds ? current.x - bounds.x : 80;
  const dy = current && bounds ? current.y + current.h + 120 - bounds.y : 80;
  const { copies, connCopies, groupCopies, ids } = duplicateItems(
    normalized.objects,
    normalized.connectors,
    { x: dx, y: dy },
    normalized.groups,
  );
  state.objects.push(...copies);
  state.connectors.push(...connCopies);
  state.groups.push(...groupCopies);
  setSelection(ids);
  commit();
  fitToContent({ animate: true });
}

export function triggerJSONImport() {
  document.getElementById('jsonInput')?.click();
}

export async function saveBoardToFile() {
  const json = JSON.stringify(boardPayload(), null, 2);
  if (window.showSaveFilePicker) {
    try {
      if (!boardFileHandle) {
        boardFileHandle = await window.showSaveFilePicker({
          suggestedName: `${slugify(state.board.name)}.json`,
          types: [{ description: 'Miro clone board', accept: { 'application/json': ['.json'] } }],
        });
      }
      const writable = await boardFileHandle.createWritable();
      await writable.write(json);
      await writable.close();
      toast('Board saved to file', { type: 'success' });
      return;
    } catch (error) {
      if (error?.name === 'AbortError') return;
      console.warn('[fs] save failed', error);
    }
  }
  exportJSON();
}

export async function openBoardFromFile() {
  if (window.showOpenFilePicker) {
    try {
      const [handle] = await window.showOpenFilePicker({
        types: [{ description: 'Miro clone board', accept: { 'application/json': ['.json'] } }],
        multiple: false,
      });
      boardFileHandle = handle;
      const file = await handle.getFile();
      await importBoardFile(file);
      return;
    } catch (error) {
      if (error?.name === 'AbortError') return;
      console.warn('[fs] open failed', error);
      toast('Could not open that file', { type: 'error' });
      return;
    }
  }
  triggerJSONImport();
}
