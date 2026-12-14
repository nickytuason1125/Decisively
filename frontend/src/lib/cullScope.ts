/* What a cull grades (2026-10-13).
 *
 * The pre-grade dialog counts the photos in the gallery, but the cull sent
 * only the OPEN folder — with OKA open and a 691-photo gallery, 34 photos
 * graded and 657 stayed Pending with no warning. The gallery is the library
 * (catalog.json accumulates across folders), so the cull now grades exactly
 * what the dialog counts: every gallery photo, grouped by its folder, plus the
 * open folder in full (it may hold files the gallery hasn't picked up yet).
 *
 * App output is excluded — Final_Portfolio / Story_ copies and cache files are
 * duplicates of library photos, not photos to grade. Already-graded photos
 * reuse their signed cached rows server-side, so only Pending ones cost time.
 */
export interface CullScope {
  folders: string[];
  explicit: Record<string, string[]>;
  count: number;
}

const OUTPUT_DIR = /[\\/](Final_Portfolio|Story_[^\\/]*|cache|contact_sheets|thumbnails)([\\/]|$)/i;

const parentOf = (p: string): string => p.replace(/[\\/][^\\/]*$/, '');

// Windows paths: case-insensitive, either slash, optional trailing slash.
// Without this an open folder typed as "c:/x/OKA/" was sent twice — once
// whole and once narrowed — and graded twice.
const dirKey = (d: string): string => d.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
const sameDir = (a: string, b: string): boolean => dirKey(a) === dirKey(b);

export function isAppOutput(path: string): boolean {
  return OUTPUT_DIR.test(parentOf(path));
}

export function cullScope(galleryPaths: string[], openFolder: string): CullScope {
  const byFolder = new Map<string, string[]>();
  for (const p of galleryPaths) {
    if (!p || isAppOutput(p)) continue;
    const f = parentOf(p);
    if (!byFolder.has(f)) byFolder.set(f, []);
    byFolder.get(f)!.push(p);
  }
  const explicit: Record<string, string[]> = {};
  let count = 0;
  for (const [f, ps] of byFolder) {
    count += ps.length;
    if (!openFolder || !sameDir(f, openFolder)) explicit[f] = ps;   // the open folder grades in full
  }
  // Open folder first: it is what the user is looking at, so it grades first.
  const folders = [...byFolder.keys()].filter(f => !openFolder || !sameDir(f, openFolder));
  if (openFolder) folders.unshift(openFolder);
  return { folders, explicit, count };
}
