/* Local non-image file attachments. Files are embedded as data URLs and stay
   in the same offline board store. */

import { state, setSelection } from './state.js';
import { addObject, createFileAttachment } from './board.js';
import { commit } from './history.js';
import { invalidate } from './render.js';
import { getViewportSize, screenToWorld } from './camera.js';
import { toast } from './ui/toast.js';

const MAX_FILE_BYTES = 25 * 1024 * 1024;

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Could not read file'));
    reader.readAsDataURL(file);
  });
}

function centerWorld() {
  const { w, h } = getViewportSize();
  return screenToWorld(w / 2, h / 2);
}

export async function addFilesAt(files, at) {
  const list = [...files].filter((file) => file && !file.type.startsWith('image/'));
  if (!list.length) return false;
  const start = at || centerWorld();
  let added = 0;
  let offset = 0;
  for (const file of list) {
    if (file.size > MAX_FILE_BYTES) {
      toast(`${file.name || 'File'} is larger than 25 MB`, { type: 'error' });
      continue;
    }
    try {
      const data = await readFileAsDataUrl(file);
      const object = createFileAttachment({
        x: start.x - 140,
        y: start.y - 54 + offset,
        name: file.name || 'Attachment',
        mime: file.type || 'application/octet-stream',
        size: file.size,
        data,
      });
      addObject(object);
      setSelection([object.id]);
      added += 1;
      offset += 122;
    } catch (error) {
      console.warn('[files] could not attach file', error);
      toast(`Could not attach ${file.name || 'file'}`, { type: 'error' });
    }
  }
  if (added) {
    commit();
    invalidate();
    toast(added === 1 ? 'File attached' : `${added} files attached`, { type: 'success' });
  }
  return added > 0;
}

export function triggerFilePicker(at) {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.style.display = 'none';
  input.addEventListener('change', async () => {
    const files = [...(input.files || [])];
    input.remove();
    if (files.length) await addFilesAt(files, at);
  });
  document.body.appendChild(input);
  input.click();
}

export function openFileAttachment(object) {
  if (!object || object.type !== 'file' || !object.data) return;
  try {
    const [head, body] = object.data.split(',');
    const mime = head.match(/:(.*?);/)?.[1] || object.mime || 'application/octet-stream';
    const binary = atob(body);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const blob = new Blob([bytes], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = object.name || 'attachment';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast('File downloaded', { type: 'success' });
  } catch (error) {
    console.warn('[files] could not open attachment', error);
    toast('Could not open that attachment', { type: 'error' });
  }
}
