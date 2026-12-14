import { memo } from 'react';
import {
  ArrowUpDown, ArrowUp, ArrowDown, LayoutGrid, RectangleHorizontal,
} from 'lucide-react';
import { Button } from '../ui/Button';
import { Chip } from '../ui/Chip';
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
  matchRate: number | null;
  graderUsed: 'fast' | 'deep' | 'scan' | null;
  loupeMode: 'loupe' | 'grid';
  setLoupeMode: (m: 'loupe' | 'grid') => void;
}

/* Sleek single-row filter bar: progressive disclosure replaces 6 separate star
 * buttons with one compact Rating selector so the bar never wraps onto 2 noisy
 * rows on 13" laptops or split panes. */
export const GalleryFilterBar = memo(function GalleryFilterBar({
  filterGrade,
  setFilterGrade,
  picks,
  mids,
  rejects,
  sortScore,
  onCycleSort,
  filterStars,
  setFilterStars,
  starCounts,
  filterFaces,
  setFilterFaces,
  faceCounts,
  matchRate,
  graderUsed,
  loupeMode,
  setLoupeMode,
}: GalleryFilterBarProps) {
  const hasFilters = filterGrade !== null || filterStars !== null || filterFaces !== null;

  return (
    <div className="flex min-h-8 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-ground px-3 py-1">
      {/* Grade filter segments */}
      <Segmented
        className="animate-fade-in"
        value={filterGrade as 'Strong' | 'Mid' | 'Weak' | null}
        onChange={(v) => setFilterGrade(filterGrade === v ? null : v)}
        options={[
          { value: 'Strong', label: 'Strong', count: picks, dot: T.gradeStrong },
          { value: 'Mid', label: 'Mid', count: mids, dot: T.ink4 },
          { value: 'Weak', label: 'Weak', count: rejects, dot: T.gradeWeak },
        ]}
      />

      <Button
        size="sm"
        variant={sortScore ? 'solid' : 'quiet'}
        onClick={onCycleSort}
        title={sortScore === 'desc' ? 'Sorted: Strong to Weak' : sortScore === 'asc' ? 'Sorted: Weak to Strong' : 'Sort by score'}
        icon={sortScore === 'desc' ? <ArrowDown size={11} /> : sortScore === 'asc' ? <ArrowUp size={11} /> : <ArrowUpDown size={11} />}
      >
        Score
      </Button>

      <div className="h-4 w-px shrink-0 bg-line" />

      {/* Compact Rating selector — replaces 6 wide star buttons */}
      <select
        aria-label="Filter by star rating"
        value={filterStars === null ? '' : String(filterStars)}
        onChange={e => setFilterStars(e.target.value === '' ? null : Number(e.target.value))}
        className={cn(
          'h-6 cursor-pointer rounded-sm border bg-surface px-2 text-xs outline-none transition-colors duration-fast ease',
          filterStars !== null
            ? 'border-mark text-mark-ink'
            : 'border-line text-ink-2 hover:border-line-strong hover:text-ink',
        )}
      >
        <option value="">All ratings</option>
        <option value="5">5★ ({starCounts[5] ?? 0})</option>
        <option value="4">4★ ({starCounts[4] ?? 0})</option>
        <option value="3">3★ ({starCounts[3] ?? 0})</option>
        <option value="2">2★ ({starCounts[2] ?? 0})</option>
        <option value="1">1★ ({starCounts[1] ?? 0})</option>
        <option value="0">Unrated ({starCounts[0] ?? 0})</option>
      </select>

      {/* Compact Face-signal selector */}
      <select
        aria-label="Filter by faces or focus"
        value={filterFaces ?? ''}
        onChange={e => setFilterFaces((e.target.value || null) as 'any' | 'soft' | null)}
        className={cn(
          'h-6 cursor-pointer rounded-sm border bg-surface px-2 text-xs outline-none transition-colors duration-fast ease',
          filterFaces !== null
            ? 'border-line-strong bg-raised text-ink'
            : 'border-line text-ink-2 hover:border-line-strong hover:text-ink',
        )}
      >
        <option value="">All subjects</option>
        <option value="any">Faces ({faceCounts.any})</option>
        <option value="soft">Soft focus ({faceCounts.soft})</option>
      </select>

      {hasFilters && (
        <Button
          size="sm"
          variant="quiet"
          onClick={() => {
            setFilterGrade(null);
            setFilterStars(null);
            setFilterFaces(null);
          }}
        >
          Clear
        </Button>
      )}

      <div className="flex-1" />

      {/* Right telemetry + Loupe/Grid toggle */}
      {matchRate !== null && (
        <Chip
          label={`Matches ${Math.round(matchRate * 100)}%`}
          title="How often Strong / Mid / Weak matched your ratings on held-out shoots."
        />
      )}
      {graderUsed && (
        <Chip
          label={graderUsed === 'deep' ? 'Deep' : graderUsed === 'scan' ? 'Scan' : 'Fast'}
          title={
            graderUsed === 'deep'
              ? 'Deep grade: each photo was read in detail.'
              : graderUsed === 'scan'
                ? 'Quick pass: technical scoring skipped.'
                : 'Fast grade: local CLIP + IQA scoring.'
          }
        />
      )}
      <Segmented
        iconOnly
        value={loupeMode}
        onChange={(v: string) => setLoupeMode(v as 'grid' | 'loupe')}
        options={[
          { value: 'loupe', icon: <RectangleHorizontal size={12} />, title: 'Loupe (E)' },
          { value: 'grid', icon: <LayoutGrid size={12} />, title: 'Grid (G)' },
        ]}
      />
    </div>
  );
});
