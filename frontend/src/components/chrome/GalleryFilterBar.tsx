import { memo, useEffect, useRef, useState } from 'react';
import {
  ArrowUpDown, ArrowUp, ArrowDown, LayoutGrid, RectangleHorizontal, ListFilter, X,
} from 'lucide-react';
import { Segmented } from '../ui/Segmented';
import { cn } from '../../lib/cn';
import { T } from '../../theme/tokens';

export interface GalleryFilterBarProps {
  filterGrade: string | null;
  setFilterGrade: (v: string | null) => void;
  picks: number;
  mids: number;
  rejects: number;
  sortScore: 'desc' | 'asc' | null;
  onCycleSort: () => void;
  filterStars: number | null;
  setFilterStars: (v: number | null) => void;
  starCounts: Record<number, number>;
  filterFaces: 'any' | 'soft' | null;
  setFilterFaces: (v: 'any' | 'soft' | null) => void;
  faceCounts: { any: number; soft: number };
  loupeMode: 'loupe' | 'grid';
  setLoupeMode: (m: 'loupe' | 'grid') => void;
}

const iconBtn = (active: boolean) => cn(
  'inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-md border-0 px-2 text-sm',
  'transition-colors duration-fast ease',
  active ? 'bg-raised-hover text-ink' : 'bg-transparent text-ink-2 hover:bg-raised hover:text-ink',
);

/* Gallery controls for the top bar, Lightroom-style: one Filter button (grade,
 * stars, subjects live in its popover), a sort button and the view toggle.
 * This used to be a full row of segments, selects and chips under the header. */
export const GalleryFilterBar = memo(function GalleryFilterBar({
  filterGrade, setFilterGrade, picks, mids, rejects,
  sortScore, onCycleSort,
  filterStars, setFilterStars, starCounts,
  filterFaces, setFilterFaces, faceCounts,
  loupeMode, setLoupeMode,
}: GalleryFilterBarProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  const active = [filterGrade, filterStars, filterFaces].filter(v => v !== null).length;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const clear = () => { setFilterGrade(null); setFilterStars(null); setFilterFaces(null); };
  const select = 'h-8 w-full cursor-pointer rounded-md border border-line bg-surface px-2 text-sm text-ink-2 outline-none hover:border-line-strong';

  return (
    <div className="flex items-center gap-1">
      <div ref={ref} className="relative">
        <button onClick={() => setOpen(v => !v)} aria-expanded={open} aria-haspopup="dialog"
          title="Filter by grade, rating or subject" className={iconBtn(open || active > 0)}>
          <ListFilter size={15} strokeWidth={1.8}/>
          <span>Filter</span>
          {active > 0 && <span className="t-num rounded-full bg-ink px-1 text-[11px] leading-4 text-ground">{active}</span>}
        </button>
        {open && (
          <div role="dialog" aria-label="Filters"
            className="elev-2 animate-fade-in absolute left-0 top-8 z-50 flex w-max min-w-panel flex-col gap-3 rounded-lg border border-line-strong bg-surface p-3">
            <div className="flex flex-col gap-1">
              <span className="text-xs text-ink-3">Grade</span>
              <Segmented
                value={filterGrade as 'Strong' | 'Mid' | 'Weak' | null}
                onChange={(v) => setFilterGrade(filterGrade === v ? null : v)}
                options={[
                  { value: 'Strong', label: 'Strong', count: picks, dot: T.gradeStrong },
                  { value: 'Mid', label: 'Mid', count: mids, dot: T.ink4 },
                  { value: 'Weak', label: 'Weak', count: rejects, dot: T.gradeWeak },
                ]}
              />
            </div>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-ink-3">Your rating</span>
              <select aria-label="Filter by star rating" className={select}
                value={filterStars === null ? '' : String(filterStars)}
                onChange={e => setFilterStars(e.target.value === '' ? null : Number(e.target.value))}>
                <option value="">Any rating</option>
                {[5, 4, 3, 2, 1].map(n => <option key={n} value={n}>{n}★ ({starCounts[n] ?? 0})</option>)}
                <option value="0">Unrated ({starCounts[0] ?? 0})</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-ink-3">Subject</span>
              <select aria-label="Filter by faces or focus" className={select}
                value={filterFaces ?? ''}
                onChange={e => setFilterFaces((e.target.value || null) as 'any' | 'soft' | null)}>
                <option value="">Any subject</option>
                <option value="any">Faces ({faceCounts.any})</option>
                <option value="soft">Soft focus ({faceCounts.soft})</option>
              </select>
            </label>
            {active > 0 && (
              <button onClick={clear}
                className="inline-flex cursor-pointer items-center gap-1 self-start border-0 bg-transparent p-0 text-sm text-ink-2 hover:text-ink">
                <X size={13}/> Clear filters
              </button>
            )}
          </div>
        )}
      </div>

      {/* Grade counter, always visible; a click is a one-tap grade filter. */}
      <div className="flex items-center" role="group" aria-label="Grade counts">
        {([['Strong', picks, T.gradeStrong], ['Mid', mids, T.ink4], ['Weak', rejects, T.gradeWeak]] as const).map(([g, n, dot]) => (
          <button key={g} onClick={() => setFilterGrade(filterGrade === g ? null : g)}
            aria-pressed={filterGrade === g}
            title={filterGrade === g ? `Showing ${g} only — click to show all` : `Show ${g} only`}
            className={iconBtn(filterGrade === g)}>
            <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: dot }}/>
            <span className="t-num">{n}</span>
            <span className="sr-only">{g}</span>
          </button>
        ))}
      </div>

      <button onClick={onCycleSort} className={iconBtn(!!sortScore)}
        aria-label={sortScore === 'desc' ? 'Sorted by score, best first' : sortScore === 'asc' ? 'Sorted by score, weakest first' : 'Sort by score'}
        title={sortScore === 'desc' ? 'Best first' : sortScore === 'asc' ? 'Weakest first' : 'Sort by score'}>
        {sortScore === 'desc' ? <ArrowDown size={15}/> : sortScore === 'asc' ? <ArrowUp size={15}/> : <ArrowUpDown size={15}/>}
      </button>

      <Segmented
        iconOnly
        value={loupeMode}
        onChange={(v: string) => setLoupeMode(v as 'grid' | 'loupe')}
        options={[
          { value: 'grid', icon: <LayoutGrid size={14} />, title: 'Grid (G)' },
          { value: 'loupe', icon: <RectangleHorizontal size={14} />, title: 'Single photo (E)' },
        ]}
      />
    </div>
  );
});
