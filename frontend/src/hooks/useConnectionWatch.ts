import { useEffect, useRef, useState } from 'react';
import { API } from '../lib/api';

/* useConnectionWatch — tells the UI when the local backend stops answering.
 *
 * Before this, a backend crash mid-session left the app looking alive: the
 * grid still rendered, but every action silently failed. The only signal was a
 * "writing engine isn't running" banner that described a different problem.
 *
 * Behaviour:
 *   healthy → probe /api/whoami every 15 s (paused while the tab is hidden)
 *   2 consecutive failures → `lost` = true, probe every 3 s
 *   first success after a loss → `lost` = false and onRecovered() fires once
 *
 * Two failures, not one, so a single slow response during a heavy grade does
 * not flash a false alarm. The probe is a tiny GET; it costs nothing.
 */
export function useConnectionWatch(onRecovered?: () => void) {
  const [lost, setLost] = useState(false);
  const [attempts, setAttempts] = useState(0);
  const fails = useRef(0);
  const wasLost = useRef(false);
  const recovered = useRef(onRecovered);
  recovered.current = onRecovered;

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const probe = async () => {
      if (stop) return;
      if (document.hidden && !wasLost.current) { timer = setTimeout(probe, 15_000); return; }
      let ok = false;
      try {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 4_000);
        const r = await fetch(`${API}/api/whoami`, { signal: ctl.signal, cache: 'no-store' });
        clearTimeout(t);
        ok = r.ok;
      } catch { ok = false; }
      if (stop) return;

      if (ok) {
        fails.current = 0;
        if (wasLost.current) {
          wasLost.current = false;
          setLost(false);
          setAttempts(0);
          recovered.current?.();
        }
      } else {
        fails.current += 1;
        if (fails.current >= 2) {
          wasLost.current = true;
          setLost(true);
          setAttempts(n => n + 1);
        }
      }
      timer = setTimeout(probe, wasLost.current ? 3_000 : 15_000);
    };

    const onOnline = () => { clearTimeout(timer); void probe(); };
    window.addEventListener('online', onOnline);
    window.addEventListener('focus', onOnline);
    timer = setTimeout(probe, 15_000);
    return () => {
      stop = true;
      clearTimeout(timer);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('focus', onOnline);
    };
  }, []);

  return { lost, attempts };
}
