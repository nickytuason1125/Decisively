/// <reference lib="webworker" />
// Off the main thread: decode, shrink to 768px on the long edge, encode WebP
// (q 0.78, ~45 KB), and hash the result with BLAKE3. Safari can't encode WebP
// from a canvas, so it falls back to JPEG; the server sniffs the real type.
import { blake3 } from '@noble/hashes/blake3.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { parseExif, type Exif } from '../app/exif.ts';
import { jpegHasExif } from '../lib/grading.ts';

export const LONG_EDGE = 768;

export interface EncodeRequest { id: number; file: File }
export type EncodeResult =
  | { id: number; ok: true; blob: Blob; hash: string; width: number; height: number; bytes: number; hasExif: boolean; exif: Exif | null }
  | { id: number; ok: false; error: string };

declare const self: DedicatedWorkerGlobalScope;

self.onmessage = async ({ data }: MessageEvent<EncodeRequest>) => {
  const { id, file } = data;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const { width, height } = bitmap;
    const scale = Math.min(1, LONG_EDGE / Math.max(width, height));
    const w = Math.round(width * scale), h = Math.round(height * scale);
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d', { alpha: false })!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();

    let blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.78 });
    if (blob.type !== 'image/webp') blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
    const hash = bytesToHex(blake3(new Uint8Array(await blob.arrayBuffer())));
    const head = new Uint8Array(await file.slice(0, 131072).arrayBuffer());
    const res: EncodeResult = { id, ok: true, blob, hash, width, height, bytes: file.size, hasExif: jpegHasExif(head), exif: parseExif(head) };
    self.postMessage(res);
  } catch (e) {
    self.postMessage({ id, ok: false, error: e instanceof Error ? e.message : 'Could not read this photo' } satisfies EncodeResult);
  }
};
