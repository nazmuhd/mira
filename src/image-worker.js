/* Off-main-thread image downscale + encode. */

self.onmessage = async (event) => {
  const { id, file } = event.data || {};
  try {
    const bitmap = await createImageBitmap(file);
    const maxDim = 1600;
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    if (typeof OffscreenCanvas === 'undefined') throw new Error('OffscreenCanvas unavailable');
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, width, height);
    if (typeof bitmap.close === 'function') bitmap.close();
    let blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.87 });
    if (!blob.type.includes('webp')) {
      blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.88 });
    }
    const reader = new FileReaderSync();
    const src = reader.readAsDataURL(blob);
    self.postMessage({ id, src, width, height });
  } catch (error) {
    self.postMessage({ id, error: String(error?.message || error) });
  }
};
