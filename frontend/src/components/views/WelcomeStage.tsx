import { useState } from 'react';
import { FolderOpen, RotateCcw } from 'lucide-react';
import { BrandMark } from '../ui/BrandMark';
import { Button } from '../ui/Button';

/* ── WelcomeStage ─────────────────────────────────────────────────────────────
 * Calm, instrument-grade empty state (Impeccable + Gallery Culling craft):
 * no spinning aurora gradients, no blueprint grids, no scan lasers, no pulsing
 * HUD dots, and no eyebrow kickers. One flat matte studio sheet on the ground. */
export function WelcomeStage({ catalogBanner, onOpenFolder, onResume, onStartFresh }: {
  catalogBanner: boolean; onOpenFolder: () => void; onResume: () => void; onStartFresh: () => void;
}) {
  const [confirmFresh, setConfirmFresh] = useState(false);

  return (
    <div className="flex h-full w-full items-center justify-center bg-ground px-4">
      <div
        className="w-full overflow-hidden rounded-md border border-line bg-surface"
        style={{ maxWidth: 'var(--w-stage)' }}
      >
        <div className="flex flex-col gap-6 px-8 py-8">
          {/* Quiet brand header — no eyebrow kicker, no pulsing status dot */}
          <div className="flex items-center gap-2">
            <BrandMark size={18} />
            <span
              className="text-md text-ink"
              style={{ fontFamily: 'var(--font-display)', fontWeight: 600, letterSpacing: 'var(--track-brand)' }}
            >
              Decisively
            </span>
          </div>

          <div className="flex flex-col gap-2">
            <h1 className="text-lg font-semibold text-ink" style={{ letterSpacing: 'var(--track-tight)', lineHeight: 'var(--leading-display)' }}>
              Open a shoot to start culling
            </h1>
            <p className="text-sm text-ink-2" style={{ lineHeight: 'var(--leading-prose)' }}>
              Choose a folder of JPEGs or RAW files, or drop photos anywhere in this window.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="ink"
              size="md"
              onClick={onOpenFolder}
              icon={<FolderOpen size={14} strokeWidth={1.75} />}
            >
              Open folder
            </Button>
            {catalogBanner && (
              <Button
                variant="default"
                size="md"
                onClick={onResume}
                icon={<RotateCcw size={13} strokeWidth={1.75} />}
              >
                Resume last session
              </Button>
            )}
          </div>
        </div>

        {/* Footer strip — quiet utility row */}
        <div className="flex items-center justify-between gap-3 border-t border-line bg-ground px-8 py-3">
          {catalogBanner ? (
            <>
              <span className="text-xs text-ink-3">Saved library ready on disk</span>
              <div className="flex items-center gap-2">
                {confirmFresh && (
                  <Button variant="default" size="sm" onClick={() => setConfirmFresh(false)}>
                    Keep it
                  </Button>
                )}
                <Button
                  size="sm"
                  variant={confirmFresh ? 'solid' : 'quiet'}
                  onClick={() => {
                    if (!confirmFresh) { setConfirmFresh(true); return; }
                    setConfirmFresh(false);
                    onStartFresh();
                  }}
                >
                  {confirmFresh ? 'Confirm clear grades' : 'Start fresh'}
                </Button>
              </div>
            </>
          ) : (
            <span className="text-xs text-ink-3">
              Works offline for local culling · Cloud handles Deep Grade &amp; Story
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
