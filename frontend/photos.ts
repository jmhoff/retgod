// Photos are resized and re-encoded in the browser before upload: a large version (2048 px on
// the long side) and a thumbnail (512 px). Re-encoding drops EXIF data, GPS position included.
import { api } from './api.ts';

const SIZES = { large: 2048, thumb: 512 } as const;

async function encode(bitmap: ImageBitmap, maxSide: number): Promise<{ blob: Blob; width: number; height: number }> {
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No canvas');
  ctx.drawImage(bitmap, 0, 0, width, height);
  const toBlob = (type: string, quality: number) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
  // WebP where the browser can write it (older Safari cannot), else JPEG.
  let blob = await toBlob('image/webp', 0.82);
  if (!blob || blob.type !== 'image/webp') blob = await toBlob('image/jpeg', 0.85);
  if (!blob) throw new Error('Could not encode the image');
  return { blob, width, height };
}

/** Thrown when the browser cannot read the picked file as an image. */
export class UnreadableImageError extends Error {}

/** A picked picture, resized for the AI to read (long side 2048 px keeps small print legible). */
export async function prepareForImport(file: File): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new UnreadableImageError(file.name);
  }
  try {
    return (await encode(bitmap, SIZES.large)).blob;
  } finally {
    bitmap.close();
  }
}

export async function uploadPhoto(recipeId: string, file: File): Promise<void> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new UnreadableImageError(file.name);
  }
  try {
    const large = await encode(bitmap, SIZES.large);
    const thumb = await encode(bitmap, SIZES.thumb);
    const form = new FormData();
    form.set('large', large.blob, 'large');
    form.set('thumb', thumb.blob, 'thumb');
    form.set('width', String(large.width));
    form.set('height', String(large.height));
    await api('POST', `/api/recipes/${recipeId}/photos`, form);
  } finally {
    bitmap.close();
  }
}
