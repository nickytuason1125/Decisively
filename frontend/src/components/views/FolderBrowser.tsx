import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X, ArrowUp, FolderOpen, HardDrive, Check } from 'lucide-react';
import { Button } from '../ui/Button';
import { cn } from '../../lib/cn';
import { Thumb } from '../photo/Thumb';
import { API } from '../../lib/api';
import { useWindowedGrid } from '../../hooks/useWindowedGrid';
import { applyClick } from '../../lib/rangeSelect';

/* ── Folder browser modal ───────────────────────────────────────── */
/* Native-feeling explorer for picking the working folder. Extracted
 * verbatim from App.tsx during the views split; all state stays owned
 * by App and arrives through props. */
/* Windows profile and system folders a photographer never wants to browse
 * (UX audit #14: the picker used to open in C:\Users listing "Default",
 * "WDAGUtilityAccount" …). Names starting with $ or . are hidden too. */
const SYSTEM_FOLDERS = new Set([
  'all users', 'default', 'default user', 'defaultaccount', 'wdagutilityaccount',
  'guest', 'public', 'system volume information', 'recovery', 'perflogs',
  'msocache', 'config.msi', 'documents and settings', 'appdata',
]);
const isSystemFolder = (p: string) => {
  const name = (p.split(/[\\/]/).pop() ?? '').toLowerCase();
  // '%USERPROFILE%'-style names are unexpanded variables some installers create.
  return name.startsWith('$') || name.startsWith('.') || name.startsWith('%') || SYSTEM_FOLDERS.has(name);
};

const TITLES = { open: 'Choose a photo folder', add: 'Add photos or folders', relink: 'Find your missing photos' };
const ACTIONS = { open: 'Use folder', add: 'Add', relink: 'Look in this folder' };

export function FolderBrowser({ mode, bPath, setBPath, bFolders: allFolders, bImages, bSelFolders, setBSelFolders, bSelImages, setBSelImages, loading, onNavigate, onGoUp, onFolderClick, onAddFolders, onAddImages, onUseFolder, onClose }: {
  mode: 'add' | 'open' | 'relink';
  bPath: string;
  setBPath: (p: string) => void;
  bFolders: string[];
  bImages: string[];
  bSelFolders: Set<string>;
  setBSelFolders: (s: Set<string>) => void;
  bSelImages: Set<string>;
  setBSelImages: React.Dispatch<React.SetStateAction<Set<string>>>;
  loading: boolean;
  onNavigate: (path: string) => void;
  onGoUp: () => void;
  onFolderClick: (e: React.MouseEvent, path: string, idx: number) => void;
  onAddFolders: (folders: string[]) => Promise<void>;
  onAddImages: (paths: string[]) => void;
  onUseFolder: () => void;
  onClose: () => void;
}) {
  /* Roots come from the SERVER, which is the side that can actually see the
   * disk. These used to be five hardcoded literals pointing at one developer's
   * user profile, so on any other machine every shortcut was a dead link. And
   * no drive was listed at all — the browser only ever lists a directory you
   * have already named, so a library on D:/ or E:/ simply could not be reached
   * without typing the path by hand. /api/places answers both. */
  const [places, setPlaces] = useState<{ label: string; path: string }[]>([]);
  const [drives, setDrives] = useState<{ label: string; path: string }[]>([]);
  const bFolders = allFolders.filter(f => !isSystemFolder(f));
  // The path bar is a real field: type or paste a path, press Enter.
  const [typed, setTyped] = useState(bPath);
  useEffect(() => { setTyped(bPath); }, [bPath]);
  // Escape closes the picker (it didn't). In the path field, Escape first
  // reverts the typing; a second press closes.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const t = e.target as HTMLElement | null;
      if (t?.tagName === 'INPUT' && (t as HTMLInputElement).value !== bPath) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, bPath]);
  // No remembered folder yet: start in Pictures rather than C:\Users.
  useEffect(() => {
    if (bPath || !places.length) return;
    const start = places.find(p => /pictures|photos/i.test(p.label)) ?? places[0];
    setBPath(start.path); onNavigate(start.path);
  }, [places, bPath, setBPath, onNavigate]);

  useEffect(() => {
    let cancelled = false;
    fetch(`${API}/api/places`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (cancelled || !d) return;
        setPlaces(d.places ?? []);
        setDrives(d.drives ?? []);
      })
      .catch(() => {/* typing a path still works; this is a convenience */});
    return () => { cancelled = true; };
  }, []);

  /* The image previews are WINDOWED: only the rows near the viewport exist,
   * so a 4,156-frame card dump issues ~a screenful of /api/thumb requests
   * instead of all of them at once (2026-09-28: every frame was requested on
   * open and the visible tiles queued behind thousands of off-screen ones).
   * The folder list shares the scroll container, so the grid's own offset
   * is measured and handed to the hook. */
  const gridRef = useRef<HTMLDivElement | null>(null);
  const selAnchor = useRef<string | null>(null);
  const [gridTop, setGridTop] = useState(0);
  useLayoutEffect(() => {
    if (gridRef.current) setGridTop(gridRef.current.offsetTop);
  }, [bFolders, bImages, loading, mode]);
  const wg = useWindowedGrid({ itemCount: bImages.length, minColWidth: 96, maxCols: 99,
                               gap: 4, rowExtra: 4, offsetTop: gridTop });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4">
      {/* A real modal: the gallery's shortcuts yield to any aria-modal dialog,
          so 1-5 here can no longer star the photo behind it (re-audit #18). */}
      <div role="dialog" aria-modal="true" aria-label={TITLES[mode]}
        className="flex h-[82vh] w-full max-w-[640px] flex-col overflow-hidden rounded-md border border-line-strong bg-surface shadow-lg">
        <div className="flex shrink-0 items-center justify-between border-b border-line px-4 py-3">
          <span className="t-label">{TITLES[mode]}</span>
          <button onClick={onClose} aria-label="Close"
            className="cursor-pointer rounded-sm border-0 bg-transparent p-1 text-ink-3 transition-colors duration-fast ease hover:bg-raised hover:text-ink">
            <X size={16}/>
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-2 border-b border-line bg-well px-3 py-2">
          <Button size="sm" onClick={onGoUp} icon={<ArrowUp size={11}/>}>Up</Button>
          <input
            value={typed}
            onChange={e => setTyped(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && typed.trim()) { setBPath(typed.trim()); onNavigate(typed.trim()); }
              if (e.key === 'Escape') setTyped(bPath);
            }}
            aria-label="Folder path — type or paste a path, then press Enter"
            spellCheck={false}
            className="t-num min-w-0 flex-1 rounded-sm border border-line-strong bg-raised px-2 py-1 text-xs text-ink-2 outline-none focus:border-ink-3 focus:text-ink"/>
          <Button
            size="sm"
            variant="solid"
            onClick={async () => {
              try {
                if (mode === 'add') {
                  // Nothing explicitly checked -> today's default: add the
                  // current folder whole. Otherwise add exactly what's
                  // checked (whole folders AND/OR individually-checked
                  // photos) together, one combined action.
                  if (bSelFolders.size === 0 && bSelImages.size === 0) {
                    await onAddFolders([bPath]);
                  } else {
                    if (bSelFolders.size) await onAddFolders(Array.from(bSelFolders));
                    if (bSelImages.size) onAddImages(Array.from(bSelImages));
                  }
                } else {
                  onUseFolder();
                }
              } catch (err) { /* non-blocking */ }
              onClose();
              setBSelFolders(new Set());
              setBSelImages(new Set());
            }}
            disabled={bImages.length===0 && bSelFolders.size===0}
            title={bImages.length === 0 && bSelFolders.size===0 ? 'This folder holds no images' : undefined}>
            {ACTIONS[mode]}
            {bSelImages.size > 0 ? (
              <span className="t-num ml-1 opacity-70">{bSelImages.size}</span>
            ) : bImages.length > 0 ? (
              <span className="t-num ml-1 opacity-70">{bImages.length}</span>
            ) : null}
          </Button>
        </div>
        <div className="flex flex-1 overflow-hidden">
          <div className="flex w-sidebar shrink-0 flex-col gap-px overflow-y-auto border-r border-line bg-well p-2">
            <p className="t-label mb-1 px-2">Quick access</p>
            {places.map(loc => (
              <button key={loc.path} onClick={() => { setBPath(loc.path); onNavigate(loc.path); }}
                className={cn(
                  'truncate rounded-sm border-0 px-2 py-1 text-left text-sm',
                  'cursor-pointer transition-colors duration-fast ease',
                  bPath === loc.path
                    ? 'bg-raised-hover text-ink'
                    : 'bg-transparent text-ink-3 hover:bg-raised hover:text-ink-2',
                )}>
                {loc.label}
              </button>
            ))}

            {/* Drives. Without these a library anywhere but the system drive
                was unreachable: browse-folder lists a directory you have
                already named, and nothing ever named D:/ or E:/. */}
            {drives.length > 0 && (
              <p className="t-label mb-1 mt-3 px-2">Drives</p>
            )}
            {drives.map(d => (
              <button key={d.path} onClick={() => { setBPath(d.path); onNavigate(d.path); }}
                title={d.path}
                className={cn(
                  'flex items-center gap-2 truncate rounded-sm border-0 px-2 py-1 text-left text-sm',
                  'cursor-pointer transition-colors duration-fast ease',
                  bPath === d.path
                    ? 'bg-raised-hover text-ink'
                    : 'bg-transparent text-ink-3 hover:bg-raised hover:text-ink-2',
                )}>
                <HardDrive size={12} className="shrink-0"/>
                <span className="truncate">{d.label}</span>
              </button>
            ))}
          </div>

            <div ref={wg.ref} onScroll={wg.onScroll} className="relative flex-1 overflow-y-auto p-4">
              {loading ? (
                <div className="flex h-full items-center justify-center text-ink-3">
                  <span className="text-sm">Reading folder…</span>
                </div>
              ) : bFolders.length===0 && bImages.length===0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 text-ink-3">
                  <FolderOpen size={28} strokeWidth={1.5}/>
                  <p className="text-sm">Nothing here</p>
                  <p className="text-sm text-ink-3">No folders or images in this location.</p>
                </div>
              ) : (
                <>
                  {bFolders.length > 0 && (
                    <div className="mb-6">
                      <p className="t-label mb-2">Folders <span className="t-num">{bFolders.length}</span></p>
                      <div className="grid gap-1" style={{ gridTemplateColumns:'repeat(auto-fill, minmax(150px,1fr))' }}>
                        {bFolders.map((f, idx) => (
                          <button key={f} onClick={(e) => onFolderClick(e, f, idx)}
                            aria-label={`Open folder ${f.split(/[\\/]/).pop()}`} title={f}
                            className={cn(
                              'flex cursor-pointer items-center gap-2 rounded-sm border px-3 py-2 text-left',
                              'transition-colors duration-fast ease',
                              bSelFolders.has(f)
                                ? 'border-mark bg-raised text-ink'
                                : 'border-line-strong bg-raised text-ink-2 hover:bg-raised-hover hover:text-ink',
                            )}>
                            <FolderOpen size={13} className="shrink-0 text-ink-3"/>
                            <span className="truncate text-sm">{f.split(/[\\/]/).pop()}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {bImages.length > 0 && (
                    <div>
                      <div className="mb-2 flex items-center justify-between">
                        <p className="t-label">Images <span className="t-num">{bImages.length}</span></p>
                        {mode === 'add' && (
                          <div className="flex items-center gap-2">
                            {bSelImages.size > 0 && (
                              <span className="t-num text-xs text-ink-3">{bSelImages.size} checked</span>
                            )}
                            <button
                              onClick={() => { selAnchor.current = null; setBSelImages(new Set(bImages)); }}
                              className="cursor-pointer border-0 bg-transparent p-0 text-xs text-ink-3 underline-offset-2 hover:text-ink hover:underline">
                              Select all
                            </button>
                            {bSelImages.size > 0 && (
                              <button
                                onClick={() => { selAnchor.current = null; setBSelImages(new Set()); }}
                                className="cursor-pointer border-0 bg-transparent p-0 text-xs text-ink-3 underline-offset-2 hover:text-ink hover:underline">
                                Clear
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                      {/* Fixed 3:2 cells (object-contain, the contact sheet's
                          never-crop rule) — the fixed stride is what the
                          windowing needs. */}
                      <div ref={gridRef} className="grid gap-1"
                        style={{ gridTemplateColumns: `repeat(${wg.cols}, minmax(0, 1fr))`,
                                 paddingTop: wg.padTop, paddingBottom: wg.padBottom }}>
                        {bImages.slice(wg.first, wg.last).map(img => {
                          const checked = bSelImages.has(img);
                          return (
                            <div key={img} className="relative aspect-[3/2] overflow-hidden rounded-sm border border-line bg-well">
                              <Thumb path={img} className="block h-full w-full object-contain"/>
                              {mode === 'add' && (
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    const r = applyClick(bSelImages, bImages, selAnchor.current, img,
                                      { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey });
                                    selAnchor.current = r.anchor;
                                    setBSelImages(r.selected);
                                  }}
                                  aria-label={checked ? 'Uncheck photo' : 'Check photo'}
                                  className={cn(
                                    'absolute right-1 top-1 flex h-4 w-4 cursor-pointer items-center justify-center rounded-[3px] border',
                                    'transition-colors duration-fast ease',
                                    checked
                                      ? 'border-mark bg-mark text-ink'
                                      : 'border-ink-3 bg-scrim text-transparent hover:border-ink-2',
                                  )}>
                                  <Check size={11} strokeWidth={3}/>
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
  );
}
