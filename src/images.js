/* Image cache. Data URLs are kept in the board JSON; decoding happens once per
   unique source and invalidates the canvas when ready. */

import { emit } from './lib.js';
import { state } from './state.js';

const cache = new Map();

export function getImage(src) {
  if (!src) return { img: null, ready: false, failed: true };
  let entry = cache.get(src);
  if (entry) return entry;
  entry = { img: new Image(), ready: false, failed: false };
  entry.img.decoding = 'async';
  entry.img.onload = () => {
    entry.ready = true;
    emit('image-load');
  };
  entry.img.onerror = () => {
    entry.failed = true;
    emit('image-load');
  };
  entry.img.src = src;
  cache.set(src, entry);
  return entry;
}

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    if (!src) {
      reject(new Error('Empty image source'));
      return;
    }
    const entry = getImage(src);
    if (entry.ready) {
      resolve(entry.img);
      return;
    }
    if (entry.failed) {
      reject(new Error('Image failed to load'));
      return;
    }
    const onLoad = () => {
      cleanup();
      resolve(entry.img);
    };
    const onError = () => {
      cleanup();
      reject(new Error('Image failed to load'));
    };
    const cleanup = () => {
      entry.img.removeEventListener('load', onLoad);
      entry.img.removeEventListener('error', onError);
    };
    entry.img.addEventListener('load', onLoad);
    entry.img.addEventListener('error', onError);
  });
}

export async function preloadBoardImages() {
  const sources = [
    ...new Set(
      state.objects
        .filter((obj) => obj.type === 'image' && obj.src)
        .map((obj) => obj.src),
    ),
  ];
  await Promise.allSettled(sources.map((src) => loadImage(src)));
}
