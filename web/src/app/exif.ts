// Camera details from a JPEG's EXIF block, read in the browser. Defensive on
// purpose: files in the wild are truncated and odd, and bad data means "no
// details", never an error.
export interface Exif {
  make?: string; model?: string; lens?: string;
  focalMm?: number; fNumber?: number; exposure?: number; iso?: number;
  /** As written by the camera: "YYYY:MM:DD HH:MM:SS", local time, no zone. */
  taken?: string;
}

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8 };

function findExifSegment(b: Uint8Array): Uint8Array | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 4 < b.length && b[i] === 0xff) {
    const marker = b[i + 1];
    const len = (b[i + 2] << 8) | b[i + 3];
    if (marker === 0xda) return null;
    if (marker === 0xe1 && b[i + 4] === 0x45 && b[i + 5] === 0x78 && b[i + 6] === 0x69 && b[i + 7] === 0x66 && b[i + 8] === 0 && b[i + 9] === 0) {
      return b.subarray(i + 10, Math.min(b.length, i + 2 + len));
    }
    i += 2 + len;
  }
  return null;
}

export function parseExif(file: Uint8Array): Exif | null {
  const t = findExifSegment(file);
  if (!t || t.length < 8) return null;
  const dv = new DataView(t.buffer, t.byteOffset, t.byteLength);
  const little = t[0] === 0x49 && t[1] === 0x49;
  if (!little && !(t[0] === 0x4d && t[1] === 0x4d)) return null;
  if (dv.getUint16(2, little) !== 42) return null;

  const read = (offset: number): Map<number, number | string | number[]> => {
    const out = new Map<number, number | string | number[]>();
    if (offset < 8 || offset + 2 > t.length) return out;
    const n = Math.min(dv.getUint16(offset, little), 256);
    for (let k = 0; k < n; k++) {
      const e = offset + 2 + k * 12;
      if (e + 12 > t.length) break;
      const tag = dv.getUint16(e, little), type = dv.getUint16(e + 2, little), count = dv.getUint32(e + 4, little);
      const size = (TYPE_SIZE[type] ?? 0) * count;
      if (!size || count > 4096) continue;
      const at = size > 4 ? dv.getUint32(e + 8, little) : e + 8;
      if (at < 0 || at + size > t.length) continue;
      if (type === 2) {
        let s = '';
        for (let j = 0; j < count && t[at + j] !== 0; j++) s += String.fromCharCode(t[at + j]);
        out.set(tag, s.trim());
      } else {
        const vals: number[] = [];
        for (let j = 0; j < count; j++) {
          if (type === 3) vals.push(dv.getUint16(at + j * 2, little));
          else if (type === 4) vals.push(dv.getUint32(at + j * 4, little));
          else if (type === 5) { const d = dv.getUint32(at + j * 8 + 4, little); vals.push(d ? dv.getUint32(at + j * 8, little) / d : NaN); }
          else vals.push(t[at + j]);
        }
        out.set(tag, vals.length === 1 ? vals[0] : vals);
      }
    }
    return out;
  };

  try {
    const ifd0 = read(dv.getUint32(4, little));
    const ptr = ifd0.get(0x8769);
    const sub = typeof ptr === 'number' ? read(ptr) : new Map();
    const str = (m: Map<number, unknown>, tag: number) => { const v = m.get(tag); return typeof v === 'string' && v ? v : undefined; };
    const num = (m: Map<number, unknown>, tag: number) => { const v = m.get(tag); return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined; };
    const exif: Exif = {
      make: str(ifd0, 0x010f), model: str(ifd0, 0x0110), lens: str(sub, 0xa434),
      focalMm: num(sub, 0x920a), fNumber: num(sub, 0x829d), exposure: num(sub, 0x829a), iso: num(sub, 0x8827),
      taken: str(sub, 0x9003) ?? str(ifd0, 0x0132),
    };
    return Object.values(exif).some((v) => v !== undefined) ? exif : null;
  } catch { return null; }
}

export const formatShutter = (s: number): string => (s >= 1 ? `${+s.toFixed(1)} s` : `1/${Math.round(1 / s)} s`);

/** Label/value pairs for the panel; empty fields are left out, never shown as dashes. */
export function exifRows(e: Exif | null | undefined): { label: string; value: string }[] {
  if (!e) return [];
  const camera = [e.make && e.model?.startsWith(e.make) ? '' : e.make, e.model].filter(Boolean).join(' ');
  const rows: { label: string; value: string }[] = [];
  if (camera) rows.push({ label: 'Camera', value: camera });
  if (e.lens) rows.push({ label: 'Lens', value: e.lens });
  if (e.focalMm) rows.push({ label: 'Focal length', value: `${Math.round(e.focalMm)} mm` });
  if (e.fNumber) rows.push({ label: 'Aperture', value: `f/${+e.fNumber.toFixed(1)}` });
  if (e.exposure) rows.push({ label: 'Shutter', value: formatShutter(e.exposure) });
  if (e.iso) rows.push({ label: 'ISO', value: String(Math.round(e.iso)) });
  const m = e.taken && /^(\d{4}):(\d{2}):(\d{2}) (\d{2}:\d{2})/.exec(e.taken);
  if (m) rows.push({ label: 'Taken', value: `${m[1]}-${m[2]}-${m[3]} ${m[4]}` });
  return rows;
}
