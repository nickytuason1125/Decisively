/* Drop-to-cull helpers (2026-10-04). Pure. */
const key = (p: string) => p.replace(/\//g, '\\').toLowerCase();

/** Append `incoming` to `current`, skipping paths already present (Windows paths compare case-insensitively). */
export function mergeDropped(current: string[], incoming: string[]): string[] {
  const seen = new Set(current.map(key));
  const out = current.slice();
  for (const p of incoming) {
    const k = key(p);
    if (!seen.has(k)) { seen.add(k); out.push(p); }
  }
  return out;
}

/** The HTML drop opens the folder picker only when the native handler did not deliver paths. */
export function shouldOpenPicker(nativeArrived: boolean): boolean {
  return !nativeArrived;
}

/** How long the HTML drop waits for the native (Python) result before falling back. */
export const NATIVE_DROP_WAIT_MS = 300;

/** Native arrivals up to this long BEFORE the HTML drop still belong to it (either event order). */
export const NATIVE_DROP_LOOKBACK_MS = 1000;

/**
 * Did the native handler deliver paths for the HTML drop that started at `t0`?
 * `nativeAt` is the last native arrival time (0 = never). Order-independent:
 * an arrival from `lookbackMs` before t0 up to now counts.
 */
export function nativeArrivedFor(t0: number, nativeAt: number, lookbackMs: number = NATIVE_DROP_LOOKBACK_MS): boolean {
  return nativeAt > 0 && nativeAt >= t0 - lookbackMs;
}

/** Parent folder of a file path. Drive roots keep their separator: `E:\x.ARW` -> `E:\` (bare `E:` is drive-relative). */
export function parentDir(p: string): string {
  const m = /^(.*)[\\/][^\\/]*$/.exec(p);
  if (!m) return '';
  const parent = m[1];
  if (parent === '') return p.charAt(0);                                      // `/x.jpg` -> `/`
  if (/^[A-Za-z]:$/.test(parent)) return parent + p.charAt(parent.length);    // `E:\x` -> `E:\`
  return parent;
}

/** Toast for a drop that held no photos directly. */
export function emptyDropMessage(skipped: number, subfolders: number): string {
  if (subfolders > 0) {
    return "No photos directly in what you dropped \u2014 folders inside it aren't opened. Drop the folder that holds the photos (e.g. 100MSDCF).";
  }
  return skipped ? `No photos in what you dropped (${skipped} other files skipped)` : 'No photos in what you dropped';
}

/** Group ticked photo paths by parent folder: the cull's folder list + exact per-folder explicit paths. */
export function dropCullTarget(ticked: string[]): { folders: string[]; explicit: Record<string, string[]>; count: number } {
  const explicit: Record<string, string[]> = {};
  for (const p of ticked) {
    const parent = parentDir(p);
    (explicit[parent] ||= []).push(p);
  }
  return { folders: Object.keys(explicit), explicit, count: ticked.length };
}
