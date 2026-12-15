import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { exifRows, formatShutter, parseExif } from '../src/app/exif.ts';
import { dominantTones, inkOn } from '../src/app/tones.ts';

/** A minimal little-endian JPEG whose EXIF carries known values. */
function jpegWithExif(): Uint8Array {
  const ascii = (s: string) => [...new TextEncoder().encode(s + '\0')];
  const u16 = (n: number) => [n & 255, n >> 8];
  const u32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24];
  const entry = (tag: number, type: number, count: number, val: number[]) => [...u16(tag), ...u16(type), ...u32(count), ...val, ...Array(4 - val.length).fill(0)];
  const make = ascii('FUJIFILM'), model = ascii('X100V'), taken = ascii('2026:11:02 17:45:09');
  const ifd0Len = 2 + 3 * 12 + 4, subLen = 2 + 5 * 12 + 4;
  let off = 8 + ifd0Len + subLen;
  const makeOff = off; off += make.length;
  const modelOff = off; off += model.length;
  const takenOff = off; off += taken.length;
  const ratOff = off; // three rationals: 1/250, 2.0 (f/2), 23/1
  const rat = (n: number, d: number) => [...u32(n), ...u32(d)];
  const ifd0 = [...u16(3), ...entry(0x010f, 2, make.length, u32(makeOff)), ...entry(0x0110, 2, model.length, u32(modelOff)),
    ...entry(0x8769, 4, 1, u32(8 + ifd0Len)), ...u32(0)];
  const sub = [...u16(5), ...entry(0x829a, 5, 1, u32(ratOff)), ...entry(0x829d, 5, 1, u32(ratOff + 8)),
    ...entry(0x8827, 3, 1, u16(400)), ...entry(0x9003, 2, taken.length, u32(takenOff)), ...entry(0x920a, 5, 1, u32(ratOff + 16)), ...u32(0)];
  const tiff = [0x49, 0x49, 42, 0, ...u32(8), ...ifd0, ...sub, ...make, ...model, ...taken, ...rat(1, 250), ...rat(2, 1), ...rat(23, 1)];
  const seg = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, ...[((seg.length + 2) >> 8) & 255, (seg.length + 2) & 255], ...seg, 0xff, 0xda, 0, 2]);
}

describe('exif', () => {
  it('reads camera, exposure and time', () => {
    const e = parseExif(jpegWithExif())!;
    assert.equal(e.make, 'FUJIFILM'); assert.equal(e.model, 'X100V');
    assert.equal(e.exposure, 1 / 250); assert.equal(e.fNumber, 2); assert.equal(e.iso, 400); assert.equal(e.focalMm, 23);
    assert.equal(e.taken, '2026:11:02 17:45:09');
  });

  it('formats rows, leaving out what is missing', () => {
    const rows = exifRows(parseExif(jpegWithExif()));
    assert.deepEqual(rows.map((r) => `${r.label}: ${r.value}`), [
      'Camera: FUJIFILM X100V', 'Focal length: 23 mm', 'Aperture: f/2', 'Shutter: 1/250 s', 'ISO: 400', 'Taken: 2026-11-02 17:45']);
    assert.deepEqual(exifRows(null), []);
    assert.equal(formatShutter(2), '2 s');
  });

  it('never throws on junk, truncation or non-JPEGs', () => {
    assert.equal(parseExif(new Uint8Array([1, 2, 3])), null);
    assert.equal(parseExif(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])), null);
    const j = jpegWithExif();
    for (const cut of [12, 20, 40, 80, 150, j.length - 5]) parseExif(j.slice(0, cut));
    const fuzz = j.slice(); for (let i = 14; i < fuzz.length; i += 7) fuzz[i] = 0xff;
    parseExif(fuzz);
  });
});

describe('tones', () => {
  const px = (...c: [number, number, number, number?][]) => Uint8ClampedArray.from(c.flatMap(([r, g, b, a]) => [r, g, b, a ?? 255]));
  it('returns the most common distinct colours, common first', () => {
    const data = px(...Array(10).fill([200, 30, 30]), ...Array(5).fill([30, 30, 200]), ...Array(3).fill([205, 35, 30]), ...Array(2).fill([20, 200, 20]));
    assert.deepEqual(dominantTones(data, 3), ['#C81E1E', '#1E1EC8', '#14C814']);
  });
  it('skips transparent pixels and handles empty input', () => {
    assert.deepEqual(dominantTones(px([255, 0, 0, 0])), []);
    assert.deepEqual(dominantTones([]), []);
  });
  it('picks readable ink', () => {
    assert.equal(inkOn('#FFFFFF'), '#000000'); assert.equal(inkOn('#101010'), '#ffffff');
  });
});
