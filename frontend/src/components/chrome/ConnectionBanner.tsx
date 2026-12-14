import { memo } from 'react';
import { WifiOff } from 'lucide-react';

/* Shown only while the local backend is unreachable. Calm, specific, and tells
 * the user what is safe: their ratings and catalog live on disk, and the page
 * reconnects by itself — no reload needed. */
export const ConnectionBanner = memo(function ConnectionBanner({
  lost, attempts,
}: { lost: boolean; attempts: number }) {
  if (!lost) return null;
  return (
    <div
      role="alert"
      className="flex shrink-0 items-center gap-2 border-b border-line-strong bg-raised px-3 py-1 text-sm text-ink"
    >
      <WifiOff size={13} className="shrink-0 text-alarm-warn" />
      <span className="min-w-0 flex-1 truncate">
        Lost connection to Decisively. Your saved ratings and catalog are safe on disk —
        reconnecting automatically{attempts > 1 ? ` (try ${attempts})` : ''}…
      </span>
    </div>
  );
});
