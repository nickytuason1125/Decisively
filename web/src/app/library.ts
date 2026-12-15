// The photo library behind the web app: filtering, sorting, what you've taught
// it, and export. Pure functions, so they're tested without a browser.
import { bucketFor, type Bucket } from '../lib/grading.ts';

export interface LibPhoto {
  /** BLAKE3 of the shrunk frame: the identity everything is saved against. */
  hash: string;
  name: string;
  score?: number;
  note?: string;
  flags: string[];
  failed?: string;
  /** True when the score is a placeholder from demo mode, not a model's grade. */
  demo?: boolean;
}

export type Filter = 'all' | Bucket | 'ungraded';
export type SortKey = 'score' | 'name' | 'stars';

/** What the photographer has decided. Stars sort; the grade buttons teach. */
export interface Mark { stars?: number; taught?: Bucket }
export type Marks = Record<string, Mark>;

export const gradeOf = (p: LibPhoto, marks: Marks): Bucket | null =>
  marks[p.hash]?.taught ?? (p.score === undefined ? null : bucketFor(p.score));

export function counts(photos: LibPhoto[], marks: Marks): Record<Filter, number> {
  const c: Record<Filter, number> = { all: photos.length, Strong: 0, Mid: 0, Weak: 0, ungraded: 0 };
  for (const p of photos) {
    const g = gradeOf(p, marks);
    if (g) c[g]++; else c.ungraded++;
  }
  return c;
}

export function view(photos: LibPhoto[], marks: Marks, filter: Filter, sort: SortKey): LibPhoto[] {
  const keep = photos.filter((p) => {
    if (filter === 'all') return true;
    const g = gradeOf(p, marks);
    return filter === 'ungraded' ? g === null : g === filter;
  });
  const by: Record<SortKey, (a: LibPhoto, b: LibPhoto) => number> = {
    score: (a, b) => (b.score ?? -1) - (a.score ?? -1),
    stars: (a, b) => (marks[b.hash]?.stars ?? 0) - (marks[a.hash]?.stars ?? 0) || (b.score ?? -1) - (a.score ?? -1),
    name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }),
  };
  return [...keep].sort(by[sort]);
}

/** Tolerant: anything wrong in storage just means starting with no marks. */
export function parseMarks(raw: string | null): Marks {
  if (!raw) return {};
  try {
    const o = JSON.parse(raw) as unknown;
    if (typeof o !== 'object' || o === null || Array.isArray(o)) return {};
    const out: Marks = {};
    for (const [hash, v] of Object.entries(o as Record<string, unknown>)) {
      if (!/^[0-9a-f]{64}$/.test(hash) || typeof v !== 'object' || v === null) continue;
      const { stars, taught } = v as Record<string, unknown>;
      const m: Mark = {};
      if (Number.isInteger(stars) && (stars as number) >= 1 && (stars as number) <= 5) m.stars = stars as number;
      if (taught === 'Strong' || taught === 'Mid' || taught === 'Weak') m.taught = taught;
      if (m.stars !== undefined || m.taught !== undefined) out[hash] = m;
    }
    return out;
  } catch { return {}; }
}

/** Set or clear one mark; clearing the last field drops the entry. */
export function withMark(marks: Marks, hash: string, patch: { stars?: number | null; taught?: Bucket | null }): Marks {
  const cur = { ...marks[hash] };
  if (patch.stars !== undefined) { if (patch.stars === null) delete cur.stars; else cur.stars = patch.stars; }
  if (patch.taught !== undefined) { if (patch.taught === null) delete cur.taught; else cur.taught = patch.taught; }
  const next = { ...marks };
  if (cur.stars === undefined && cur.taught === undefined) delete next[hash]; else next[hash] = cur;
  return next;
}

/** Demo mode: a stable placeholder score so the interface can be tried with no
 *  account. It says nothing about the photo and is always labelled as a demo. */
export function demoScore(hash: string): number {
  const n = parseInt(hash.slice(0, 6), 16) / 0xffffff;
  return Math.round((0.2 + n * 0.7) * 100) / 100;
}

const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** One row per photo, in the order shown. Opens in a spreadsheet; the filenames are what Lightroom needs. */
export function exportCsv(rows: LibPhoto[], marks: Marks): string {
  const head = 'filename,grade,score,stars,note';
  const lines = rows.map((p) => [
    csvCell(p.name), gradeOf(p, marks) ?? '', p.score === undefined ? '' : String(Math.round(p.score * 100)),
    String(marks[p.hash]?.stars ?? ''), csvCell(p.note ?? ''),
  ].join(','));
  return [head, ...lines].join('\n') + '\n';
}

/** Plain list of filenames: paste into Lightroom's filename filter or a file manager search. */
export const exportNames = (rows: LibPhoto[]): string => rows.map((p) => p.name).join('\n');

/** Next/previous index in a list, stopping at the ends. */
export const step = (i: number, delta: number, len: number): number => Math.min(len - 1, Math.max(0, i + delta));
