// A shareable slide for one frame: the photo, its tones and a line of camera
// details. Drawn on a canvas in the browser; nothing is uploaded.
import { exifRows, type Exif } from './exif.ts';
import { inkOn } from './tones.ts';

export type SlideShape = 'portrait' | 'square' | 'landscape';
export const SHAPES: Record<SlideShape, { label: string; w: number; h: number }> = {
  portrait: { label: 'Portrait 4:5', w: 1080, h: 1350 },
  square: { label: 'Square 1:1', w: 1080, h: 1080 },
  landscape: { label: 'Landscape 1.91:1', w: 1200, h: 628 },
};

export async function drawSlide(photo: Blob, shape: SlideShape, tones: string[], exif: Exif | null, name: string): Promise<Blob> {
  const { w, h } = SHAPES[shape];
  const bitmap = await createImageBitmap(photo);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const g = canvas.getContext('2d')!;
  const paper = tones[0] ?? '#1b1d20';
  const ink = inkOn(paper);
  g.fillStyle = paper; g.fillRect(0, 0, w, h);

  const pad = Math.round(w * 0.05);
  const stripH = tones.length ? Math.round(h * 0.035) : 0;
  const footH = Math.round(h * 0.09);
  const boxW = w - pad * 2, boxH = h - pad * 2 - footH - (stripH ? stripH + pad / 2 : 0);
  const s = Math.min(boxW / bitmap.width, boxH / bitmap.height);
  const dw = bitmap.width * s, dh = bitmap.height * s;
  g.drawImage(bitmap, pad + (boxW - dw) / 2, pad + (boxH - dh) / 2, dw, dh);
  bitmap.close();

  if (stripH) {
    const y = pad + boxH + pad / 2, sw = boxW / tones.length;
    tones.forEach((t, i) => { g.fillStyle = t; g.fillRect(pad + i * sw, y, sw, stripH); });
  }
  const rows = exifRows(exif).filter((r) => ['Focal length', 'Aperture', 'Shutter', 'ISO'].includes(r.label));
  const line = rows.map((r) => r.value).join('  ·  ');
  g.fillStyle = ink; g.globalAlpha = 0.85;
  g.font = `600 ${Math.round(footH * 0.32)}px "Geist Variable", system-ui, sans-serif`;
  g.textBaseline = 'alphabetic';
  g.fillText(name.replace(/\.[^.]+$/, ''), pad, h - pad - footH * 0.42);
  g.font = `400 ${Math.round(footH * 0.26)}px "Geist Variable", system-ui, sans-serif`;
  g.globalAlpha = 0.65;
  if (line) g.fillText(line, pad, h - pad - footH * 0.05);
  g.globalAlpha = 1;
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not draw the slide'))), 'image/png'));
}
