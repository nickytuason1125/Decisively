import { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { Thumb } from '../photo/Thumb';
import { Button } from '../ui/Button';
import { applyClick } from '../../lib/rangeSelect';
import { useWindowedGrid } from '../../hooks/useWindowedGrid';
import { cn } from '../../lib/cn';

/* Drop-to-cull contact sheet (2026-10-04). Every dropped photo starts ticked
 * (Lightroom import style). Click toggles, Shift+click ticks/unticks a range,
 * Ctrl+click toggles one. "Cull" hands the ticked paths back to App.
 * Modal: Escape cancels, Tab is trapped, focus is restored on close, and
 * tiles are keyboard-operable checkboxes (Space/Enter; Shift extends a range). */
export function DropPreview({ paths, skipped, subfolders = 0, onCull, onCancel }: {
  paths: string[];
  skipped: number;
  subfolders?: number;
  onCull: (ticked: string[]) => void;
  onCancel: () => void;
}) {
  const [ticked, setTicked] = useState<Set<string>>(() => new Set(paths));
  const anchor = useRef<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  // Newly merged drops arrive ticked.
  const known = useRef<Set<string>>(new Set(paths));
  useEffect(() => {
    const fresh = paths.filter(p => !known.current.has(p));
    if (fresh.length) {
      fresh.forEach(p => known.current.add(p));
      setTicked(prev => { const n = new Set(prev); fresh.forEach(p => n.add(p)); return n; });
    }
  }, [paths]);

  const wg = useWindowedGrid({ itemCount: paths.length, minColWidth: 160, maxCols: 99,
                               gap: 4, rowExtra: 4 });

  // Modal accessibility (mirrors the pre-grade dialog): Escape = Cancel, Tab
  // trapped inside, focus restored to the trigger on close.
  useEffect(() => {
    const prevFocus = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onCancelRef.current(); return; }
      if (e.key !== 'Tab') return;
      const root = dialogRef.current;
      if (!root) return;
      const nodes = root.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      if (!nodes.length) { e.preventDefault(); return; }
      const first = nodes[0], last = nodes[nodes.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === root)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); prevFocus?.focus?.(); };
  }, []);

  const toggle = (p: string, mods: { shift: boolean; ctrl: boolean }) => {
    const r = applyClick(ticked, paths, anchor.current, p, mods);
    anchor.current = r.anchor;
    setTicked(r.selected);
  };
  const click = (e: React.MouseEvent, p: string) => {
    // The Thumb's retry control lives inside the tile; it must not tick.
    if ((e.target as HTMLElement).closest('[role="button"]')) return;
    e.preventDefault();
    toggle(p, { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey });
  };
  const keyDown = (e: React.KeyboardEvent, p: string) => {
    if (e.target !== e.currentTarget) return;   // keys meant for the retry control
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      toggle(p, { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey });
    }
  };
  const tickedInOrder = paths.filter(p => ticked.has(p));

  return (
    <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Dropped photos"
         className="fixed inset-0 z-[450] flex flex-col bg-well p-4 outline-none">
      <div className="mb-3 flex items-center gap-3">
        <div className="text-ink">
          {paths.length.toLocaleString()} photo{paths.length === 1 ? '' : 's'} dropped
          <span className="t-num ml-2 text-ink-3">· {tickedInOrder.length.toLocaleString()} ticked</span>
          {skipped > 0 && <span className="ml-2 text-ink-3">· {skipped} other file{skipped === 1 ? '' : 's'} skipped</span>}
          {subfolders > 0 && <span className="ml-2 text-ink-3">· {subfolders} subfolder{subfolders === 1 ? '' : 's'} not opened</span>}
        </div>
        <span className="text-xs text-ink-3">Click to tick · Shift+click for a range · Ctrl+click to toggle</span>
        <div className="ml-auto flex gap-2">
          <Button onClick={() => { anchor.current = null; setTicked(new Set(paths)); }}>Select all</Button>
          <Button onClick={() => { anchor.current = null; setTicked(new Set()); }}>Select none</Button>
          <Button onClick={onCancel}>Cancel</Button>
          <Button variant="solid" disabled={!tickedInOrder.length}
                  onClick={() => onCull(tickedInOrder)}>
            Cull {tickedInOrder.length.toLocaleString()} photo{tickedInOrder.length === 1 ? '' : 's'}
          </Button>
        </div>
      </div>
      <div ref={wg.ref} onScroll={wg.onScroll} className="min-h-0 flex-1 overflow-y-auto">
        {/* Fixed 3:2 cells (the contact sheet's never-crop rule): the fixed
            stride is what the windowing needs. */}
        <div className="grid gap-1"
             style={{ gridTemplateColumns: `repeat(${wg.cols}, minmax(0, 1fr))`,
                      paddingTop: wg.padTop, paddingBottom: wg.padBottom }}>
          {paths.slice(wg.first, wg.last).map(p => {
            const on = ticked.has(p);
            return (
              <div key={p} role="checkbox" aria-checked={on} tabIndex={0}
                   aria-label={p.replace(/^.*[\\/]/, '')}
                   onClick={(e) => click(e, p)} onKeyDown={(e) => keyDown(e, p)}
                   className={cn('relative aspect-[3/2] cursor-pointer overflow-hidden rounded-sm border bg-well select-none',
                                 on ? 'border-mark' : 'border-line opacity-60')}>
                <Thumb path={p} className="block h-full w-full object-contain"/>
                <span aria-hidden className={cn(
                  'absolute right-1 top-1 flex h-4 w-4 items-center justify-center rounded-[3px] border',
                  on ? 'border-mark bg-mark text-ink' : 'border-ink-3 bg-scrim text-transparent')}>
                  <Check size={11} strokeWidth={3}/>
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
