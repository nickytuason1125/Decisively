// Draws the app icon (a frame circled in marker red) as PNGs, no image
// libraries needed. Run once: `npm run icons`. Output is committed.
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

const out = resolve(import.meta.dirname, '../public/icons');
const PAPER = [0xec, 0xee, 0xeb], INK = [0x23, 0x26, 0x2a], RED = [0xd2, 0x1f, 0x1b];

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (const b of buf) { c = (crc ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, maskable) {
  const S = 4, raw = Buffer.alloc(size * (size * 3 + 1));
  const pad = maskable ? 0.2 : 0.1;                  // maskable icons keep the safe zone clear
  const inner = 1 - pad * 2;
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const acc = [0, 0, 0];
      for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
        const u = ((x + (sx + 0.5) / S) / size - pad) / inner, v = ((y + (sy + 0.5) / S) / size - pad) / inner;
        let c = PAPER;
        if (Math.abs(u - 0.5) < 0.29 && Math.abs(v - 0.5) < 0.2) c = INK;
        const r = Math.hypot((u - 0.5) / 0.44, (v - 0.5) / 0.36);
        const ang = Math.atan2(v - 0.5, u - 0.5);
        if (Math.abs(r - 1) < 0.075 && !(ang > 1.95 && ang < 2.45)) c = RED;   // a gap where the marker lifted
        for (let i = 0; i < 3; i++) acc[i] += c[i];
      }
      const o = y * (size * 3 + 1) + 1 + x * 3;
      for (let i = 0; i < 3; i++) raw[o + i] = Math.round(acc[i] / (S * S));
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

await mkdir(out, { recursive: true });
for (const [name, size, maskable] of [['icon-192.png', 192, false], ['icon-512.png', 512, false], ['maskable-512.png', 512, true], ['apple-touch-icon.png', 180, false]]) {
  await writeFile(resolve(out, name), png(size, maskable));
  console.log(name);
}
await writeFile(resolve(out, 'icon.svg'), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="5" fill="#eceeeb"/><rect x="5.5" y="7.5" width="13" height="9" rx="1.2" fill="#23262a"/><path d="M3.5 12.2c.2-5 4.3-8.4 9.4-8 5 .4 8.3 4 7.7 8.6-.6 4.4-4.9 7.1-9.6 6.6-4.4-.5-7.3-3.3-7.4-7.6" fill="none" stroke="#d21f1b" stroke-width="1.8" stroke-linecap="round"/></svg>\n`);
console.log('icon.svg');
