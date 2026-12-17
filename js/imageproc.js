// Image loading, downscaling, rotation and cropping, all client-side via <canvas>.
export const MAX_HOLE_PX = 3072;   // stored hole images: longest side
const MAX_SOURCE_PX = 5000;        // working copy of an uploaded source image

export function loadImageFromBlob(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => resolve({ img, url });
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This file could not be read as an image. Try a JPG or PNG screenshot.')); };
    img.src = url;
  });
}

function canvasOf(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  return c;
}

/** Draw an image (or canvas) into a new canvas, scaled so its longest side <= max. */
export function toCanvas(src, max = MAX_SOURCE_PX) {
  const w = src.naturalWidth || src.width, hgt = src.naturalHeight || src.height;
  const k = Math.min(1, max / Math.max(w, hgt));
  const c = canvasOf(w * k, hgt * k);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return c;
}

/** Rotate a canvas by quarter turns (1 = 90° clockwise). */
export function rotateCanvas(src, quarter) {
  const q = ((quarter % 4) + 4) % 4;
  if (q === 0) return src;
  const c = q % 2 ? canvasOf(src.height, src.width) : canvasOf(src.width, src.height);
  const ctx = c.getContext('2d');
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((q * Math.PI) / 2);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return c;
}

/** Crop a canvas to a normalised rectangle {x0,y0,x1,y1} and downscale. */
export function cropCanvas(src, r, max = MAX_HOLE_PX) {
  const x0 = Math.min(r.x0, r.x1) * src.width, x1 = Math.max(r.x0, r.x1) * src.width;
  const y0 = Math.min(r.y0, r.y1) * src.height, y1 = Math.max(r.y0, r.y1) * src.height;
  const w = x1 - x0, hgt = y1 - y0;
  if (w < 20 || hgt < 20) throw new Error('The crop area is too small.');
  const k = Math.min(1, max / Math.max(w, hgt));
  const c = canvasOf(w * k, hgt * k);
  c.getContext('2d').drawImage(src, x0, y0, w, hgt, 0, 0, c.width, c.height);
  return c;
}

/** Encode canvas as JPEG. Returns {data: ArrayBuffer, mime, width, height}. */
export function encodeCanvas(c, quality = 0.9) {
  return new Promise((resolve, reject) => {
    c.toBlob(async (blob) => {
      if (!blob) return reject(new Error('Could not encode image (the device may be low on memory).'));
      resolve({ data: await blob.arrayBuffer(), mime: 'image/jpeg', width: c.width, height: c.height });
    }, 'image/jpeg', quality);
  });
}

// Object-URL cache for stored images (ArrayBuffer -> blob URL)
const urlCache = new Map();
export function imageURL(img) {
  if (!img) return null;
  const key = img.id + '|' + (img.updatedAt || '');   // a course update can replace an image's picture
  let u = urlCache.get(key);
  if (!u) { u = URL.createObjectURL(new Blob([img.data], { type: img.mime })); urlCache.set(key, u); }
  return u;
}

/** Surroundings picture (image.context, base64 JPEG) as a blob URL, or null. */
export function contextURL(img) {
  const c = img?.context;
  if (!c?.data) return null;
  const key = 'ctx|' + img.id + '|' + (img.updatedAt || '');
  let u = urlCache.get(key);
  if (!u) {
    const bin = atob(c.data), a = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
    u = URL.createObjectURL(new Blob([a], { type: c.mime || 'image/jpeg' })); urlCache.set(key, u);
  }
  return u;
}
