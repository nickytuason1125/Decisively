// The handful of colours that carry a frame, sampled from pixels. Pure, so it
// runs the same in the browser and in tests.

/** `rgba` is a flat RGBA array (e.g. canvas ImageData.data). Returns up to `n` hex colours, most common first. */
export function dominantTones(rgba: ArrayLike<number>, n = 5): string[] {
  // Bucket to 4 bits per channel, count, then take the most common buckets that
  // are visibly different from the ones already chosen.
  const bins = new Map<number, { count: number; r: number; g: number; b: number }>();
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3] < 128) continue;
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const bin = bins.get(key);
    if (bin) { bin.count++; bin.r += r; bin.g += g; bin.b += b; } else bins.set(key, { count: 1, r, g, b });
  }
  const ranked = [...bins.values()].sort((a, b) => b.count - a.count)
    .map((x) => [Math.round(x.r / x.count), Math.round(x.g / x.count), Math.round(x.b / x.count)] as const);
  const picked: (readonly [number, number, number])[] = [];
  for (const c of ranked) {
    if (picked.every((p) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) > 48)) picked.push(c);
    if (picked.length === n) break;
  }
  return picked.map(([r, g, b]) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`.toUpperCase());
}

/** Black or white, whichever reads better on this colour. */
export function inkOn(hex: string): '#000000' | '#ffffff' {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000000' : '#ffffff';
}
