import { memo, useEffect, useRef, useState } from 'react';
import {
  FolderOpen, Sparkles, Download, Plus, MoreHorizontal,
  Zap, Cloud, ArrowUpDown,
  Target, CheckCircle2,
} from 'lucide-react';
import { Button } from '../ui/Button';
import { Chip } from '../ui/Chip';
import { BrandMark } from '../ui/BrandMark';
import { cn } from '../../lib/cn';
import { T } from '../../theme/tokens';
import { ramReadiness } from '../../lib/grading';
import { APP_VERSION } from '../../lib/version';
import type { CloudStatusSummary } from '../CloudLLMSettings';

export interface AppHeaderProps {
  folder: string;
  foldersCount: number;
  photosCount: number;
  isDone: boolean;
  isGrading: boolean;
  mainTab: 'gallery' | 'duplicates' | 'creative';
  onOpenCloudSettings: () => void;
  graderStatus: any;
  sysRam: any;
  ramPopoverOpen: boolean;
  setRamPopoverOpen: React.Dispatch<React.SetStateAction<boolean>>;
  scanMode: boolean;
  setScanMode: React.Dispatch<React.SetStateAction<boolean>>;
  teachActive: boolean;
  onToggleTeach: () => void;
  onOpenRatingCheck: () => void;
  onSortFiles: () => void;
  onOpenExport: () => void;
  onOpenBrowser: () => void;
  onOpenAddFolder: () => void;
  onStartGrade: () => void;
  gradeProgressDisplay: number;
  gradeEtaSecs: number | null;
  children?: React.ReactNode;
  matchRate?: number | null;
}

function shortModelName(model: string): string {
  if (!model) return 'Cloud';
  const parts = model.split('/');
  const tail = parts[parts.length - 1] || model;
  return tail.length > 20 ? `${tail.slice(0, 18)}…` : tail;
}

export const AppHeader = memo(function AppHeader({
  folder,
  foldersCount,
  photosCount,
  isDone,
  isGrading,
  mainTab,
  onOpenCloudSettings,
  graderStatus,
  sysRam,
  ramPopoverOpen,
  setRamPopoverOpen,
  scanMode,
  setScanMode,
  teachActive,
  onToggleTeach,
  onOpenRatingCheck,
  onSortFiles,
  onOpenExport,
  onOpenBrowser,
  onOpenAddFolder,
  onStartGrade,
  gradeProgressDisplay,
  gradeEtaSecs,
  children,
  matchRate = null,
}: AppHeaderProps) {
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!toolsOpen) return;
    const onDown = (e: MouseEvent) => {
      if (toolsRef.current && !toolsRef.current.contains(e.target as Node)) {
        setToolsOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setToolsOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [toolsOpen]);

  const ram = (sysRam || graderStatus) ? ramReadiness(sysRam ?? graderStatus) : null;
  const showCpuWarn = graderStatus?.compute_device === 'cpu';

  return (
    <header className="relative z-30 shrink-0 border-b border-line bg-surface">
      <div className="flex h-12 min-w-0 items-center gap-2 px-3">
        <span className="flex shrink-0 items-center pr-1" title={`Decisively v${APP_VERSION}`} aria-label="Decisively">
          <BrandMark size={16} />
        </span>

        {/* Folder controls */}
        <Button onClick={onOpenBrowser} title="Open folder" icon={<FolderOpen size={13} />}>
          {photosCount > 0
            ? (foldersCount > 1 ? `${foldersCount} folders` : folder.split(/[\\/]/).pop())
            : 'Open folder'}
        </Button>
        {photosCount > 0 && (
          <Button
            onClick={onOpenAddFolder}
            title="Add another folder"
            aria-label="Add another folder"
            variant="quiet"
            icon={<Plus size={14} />}
          />
        )}

        {/* Gallery controls (filter, sort, view) — passed in by App. */}
        {children}

        <div className="flex-1" />

        {/* CPU fallback warning only when relevant */}
        {showCpuWarn && (
          <Chip
            label="CPU"
            tone="warn"
            title="Local CLIP encoder running on CPU — no CUDA GPU detected or VRAM too low"
          />
        )}

        {/* System RAM chip — compact; popover when tight or critical */}
        {/* Hidden on the cloud engine: this computer's memory decides nothing there (UX audit #6). */}
        {ram && ram.level !== 'unknown' && ram.readout !== 'Cloud' && (() => {
          const tone = ({ clear: 'neutral', tight: 'warn', critical: 'crit' } as const)[ram.level];
          const ramFloorGb = ram.min;
          const guidance =
            ram.level === 'critical'
              ? `Browsing is safe. Grading needs ~${ramFloorGb} GB free — close heavy apps, then retry.`
              : ram.level === 'tight'
                ? 'Grading will run, though closing heavy apps keeps the local encoder at full speed.'
                : 'Clear to grade — plenty of headroom.';
          return (
            <span className="relative inline-flex shrink-0">
              <button
                onClick={() => ram.level !== 'clear' && setRamPopoverOpen(v => !v)}
                aria-label={`System memory: ${ram.readout}`}
                className={cn('border-0 bg-transparent p-0', ram.level !== 'clear' && 'cursor-pointer')}
                title={ram.level !== 'clear' ? 'Memory guidance' : ram.tip}
              >
                <Chip
                  label="RAM"
                  title={ram.tip}
                  tone={tone}
                  numeric
                  value={ram.free != null ? `${ram.free.toFixed(1)} GB` : ram.readout}
                />
              </button>
              {ramPopoverOpen && ram.level !== 'clear' && (
                <div className="elev-2 animate-fade-in absolute right-0 top-8 z-50 w-panel rounded-md border border-line-strong bg-surface p-3">
                  <p className="t-label mb-2">Memory</p>
                  <p className="t-num mb-2 text-sm text-ink">
                    {ram.free?.toFixed(1)} GB free
                    {ram.total != null ? <> of <span className="t-num">{ram.total?.toFixed(1)}</span> GB</> : null}
                    {ram.percent != null && <> · <span className="t-num">{ram.percent.toFixed(0)}%</span> used</>}
                  </p>
                  <p className="mb-2 text-xs leading-prose text-ink-2">{guidance}</p>
                  <p className="text-xs text-ink-4">
                    Grade floor: <span className="t-num">{ramFloorGb} GB</span> free.
                  </p>
                </div>
              )}
            </span>
          );
        })()}

        {/* Active Teach indicator when in rating-set mode */}
        {teachActive && (
          <Button size="sm" variant="solid" onClick={onToggleTeach} title="Exit Teach set and show all photos">
            Show all
          </Button>
        )}

        {/* Export */}
        {isDone && (
          <Button onClick={onOpenExport} icon={<Download size={13} />}>
            Export
          </Button>
        )}

        {/* Secondary tools overflow menu — keeps header single-row */}
        {!isGrading && mainTab !== 'creative' && (
          <div ref={toolsRef} className="relative shrink-0">
            <Button
              variant={toolsOpen || scanMode ? 'solid' : 'quiet'}
              onClick={() => setToolsOpen(v => !v)}
              aria-expanded={toolsOpen}
              title="More: quick pass, teach, rating check, cloud settings"
              aria-label="More options"
              icon={<MoreHorizontal size={16} />}
            />
            {toolsOpen && (
              <div className="elev-2 animate-fade-in absolute right-0 top-8 z-50 flex w-panel flex-col gap-1 rounded-md border border-line-strong bg-surface p-2">
                <button
                  onClick={() => { setScanMode(v => !v); setToolsOpen(false); }}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-sm border-0 bg-transparent px-2 py-2 text-left text-xs text-ink-2 transition-colors duration-fast ease hover:bg-raised hover:text-ink"
                >
                  <span className="flex items-center gap-2">
                    <Zap size={12} fill={scanMode ? 'currentColor' : 'none'} />
                    Quick pass (skip IQA)
                  </span>
                  <span className="t-label">{scanMode ? 'ON' : 'OFF'}</span>
                </button>
                {isDone && (
                  <button
                    onClick={() => { setToolsOpen(false); onToggleTeach(); }}
                    className="flex cursor-pointer items-center justify-between gap-2 rounded-sm border-0 bg-transparent px-2 py-2 text-left text-xs text-ink-2 transition-colors duration-fast ease hover:bg-raised hover:text-ink"
                  >
                    <span className="flex items-center gap-2">
                      <Target size={12} />
                      {teachActive ? 'Exit Teach set' : 'Teach (50 borderline)'}
                    </span>
                  </button>
                )}
                <button
                  onClick={() => { setToolsOpen(false); onOpenRatingCheck(); }}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-sm border-0 bg-transparent px-2 py-2 text-left text-xs text-ink-2 transition-colors duration-fast ease hover:bg-raised hover:text-ink"
                >
                  <span className="flex items-center gap-2">
                    <CheckCircle2 size={12} />
                    Rating check
                  </span>
                </button>
                {isDone && (
                  <button
                    onClick={() => { setToolsOpen(false); onSortFiles(); }}
                    className="flex cursor-pointer items-center justify-between gap-2 rounded-sm border-0 bg-transparent px-2 py-2 text-left text-xs text-ink-2 transition-colors duration-fast ease hover:bg-raised hover:text-ink"
                  >
                    <span className="flex items-center gap-2">
                      <ArrowUpDown size={12} />
                      Sort files on disk
                    </span>
                  </button>
                )}
                {matchRate !== null && (
                  <div className="px-2 py-2 text-xs text-ink-3">
                    <p className="text-ink-2">
                      Agrees with your grades <span className="t-num text-ink">{Math.round(matchRate * 100)}%</span>
                    </p>
                    <p className="mt-px">
                      How often its Strong / Mid / Weak matched the grades you set with those
                      buttons, tested on shoots it hadn't learned from. Stars don't count.
                    </p>
                  </div>
                )}
                <div className="my-1 h-px w-full bg-line" />
                <button
                  onClick={() => { setToolsOpen(false); onOpenCloudSettings(); }}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-sm border-0 bg-transparent px-2 py-2 text-left text-xs text-ink-2 transition-colors duration-fast ease hover:bg-raised hover:text-ink"
                >
                  <span className="flex items-center gap-2">
                    <Cloud size={12} />
                    Cloud settings…
                  </span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* Primary Grade / Progress action */}
        {isGrading ? (
          <div className="flex h-6 min-w-[160px] shrink-0 items-center gap-2 rounded-sm border border-line-strong bg-raised px-2">
            <div className="flex-1 overflow-hidden rounded-sm bg-well" style={{ height: 3 }}>
              <div
                className="h-full bg-ink-3 transition-[width] duration-slow ease"
                style={{ width: `${Math.max(2, gradeProgressDisplay * 100)}%` }}
              />
            </div>
            <span className="t-num shrink-0 text-xs text-ink">
              {Math.round(gradeProgressDisplay * 100)}%
            </span>
            {gradeEtaSecs !== null && gradeEtaSecs > 3 && (
              <span className="t-num shrink-0 text-xs text-ink-3">
                {gradeEtaSecs >= 60 ? `${Math.floor(gradeEtaSecs / 60)}m ${gradeEtaSecs % 60}s` : `${gradeEtaSecs}s`}
              </span>
            )}
          </div>
        ) : mainTab !== 'creative' ? (
          <Button
            variant="solid"
            onClick={onStartGrade}
            // Not `disabled`: a disabled button can't be focused or clicked, so
            // keyboard, touch and screen-reader users never learned why. It
            // looks inactive and a click says "Open a folder first" (re-audit #4).
            aria-disabled={photosCount === 0}
            className={photosCount === 0 ? 'opacity-50' : undefined}
            title={photosCount === 0
              ? 'Open a folder first — there is nothing to grade yet'
              : 'Choose what to grade: new photos only, or everything again'}
            icon={scanMode ? <Zap size={12} fill="currentColor" /> : <Sparkles size={12} />}
          >
            {/* One label (UX audit #12): the dialog asks whether to keep or
                replace existing grades, so the button never implies it. */}
            {scanMode ? 'Quick grade…' : 'Grade…'}
          </Button>
        ) : null}
      </div>
    </header>
  );
});

/* Cloud credit — lives in the bottom bar now (2026 reskin): it's account
 * status, not something you act on while culling. */
export const CloudPill = memo(function CloudPill({ cloudStatus, onOpenCloudSettings }: {
  cloudStatus: CloudStatusSummary | null;
  onOpenCloudSettings: () => void;
}) {
          const COST_PER_PHOTO_USD = 0.005;
          const cap = cloudStatus?.monthly_cap_usd ?? 0;
          const spent = cloudStatus?.month_usd ?? 0;
          const hasCap = cap > 0;
          const photosLeft = hasCap
            ? Math.max(0, Math.floor(Math.max(0, cap - spent) / COST_PER_PHOTO_USD))
            : null;
          const isLow = photosLeft !== null && photosLeft < 100;
          const isEmpty = photosLeft !== null && photosLeft === 0;
          return (
            <button
              onClick={onOpenCloudSettings}
              title={
                cloudStatus?.active
                  ? photosLeft !== null
                    ? `Cloud grading ready — ~${photosLeft.toLocaleString()} photos remaining ($${Math.max(0, cap - spent).toFixed(2)} of $${cap.toFixed(2)} budget). Click to manage.`
                    : 'Cloud grading ready — no spending cap set. Click to manage.'
                  : 'Cloud processing is off. Click to configure.'
              }
              className={cn(
                'inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-sm border px-2 text-xs',
                'transition-colors duration-fast ease',
                cloudStatus?.active
                  ? 'border-transparent bg-transparent text-ink-3 hover:bg-raised hover:text-ink'
                  : 'border-transparent bg-transparent text-ink-3 hover:bg-raised hover:text-ink-2',
              )}
            >
              <span
                aria-hidden
                className="h-2 w-2 shrink-0 rounded-full"
                style={{
                  background: !cloudStatus?.active
                    ? T.ink4
                    : isEmpty
                      ? T.alarmCrit
                      : isLow
                        ? T.alarmWarn
                        : T.gradeStrong,
                }}
              />
              <Cloud size={11} className="shrink-0 opacity-75" />
              <span className="truncate">
                {cloudStatus?.active ? 'Cloud' : 'Cloud off'}
              </span>
              {cloudStatus?.active && (
                <span className="t-num text-ink-3">
                  {photosLeft !== null ? `${photosLeft.toLocaleString()} photos left` : 'no limit'}
                </span>
              )}
            </button>
          );
        });
