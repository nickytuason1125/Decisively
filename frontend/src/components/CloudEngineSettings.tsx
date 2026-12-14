import { useEffect, useState } from 'react';
import axios from 'axios';
import { Cpu } from 'lucide-react';
import { API } from '../lib/api';
import { Button } from './ui/Button';
import { Input } from './ui/Inputs';
import { Switch } from './ui/Switch';
import { T } from '../theme/tokens';

/* Cloud grading engine (pay per use) — runs SigLIP-2 + TOPIQ + NIMA on a
 * serverless GPU worker, so grading needs ~0.3 GB of laptop RAM instead of
 * ~3.8 GB. Only small EXIF-stripped previews leave the machine. The key is
 * write-only here: the server returns its last four characters. */

interface EngineStatus {
  enabled: boolean;
  switch_on: boolean;
  url: string;
  has_key: boolean;
  key_last4: string;
  monthly_cap_photos: number;
  month_photos: number;
  cap_reached: boolean;
  allow_local: boolean;
}

export function CloudEngineSettings() {
  const [st, setSt] = useState<EngineStatus | null>(null);
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const [cap, setCap] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  const apply = (d: EngineStatus) => { setSt(d); setUrl(d.url); setCap(String(d.monthly_cap_photos)); };
  useEffect(() => {
    axios.get(`${API}/api/cloud-engine`).then(r => apply(r.data)).catch(() => setSt(null));
  }, []);

  const save = async (body: Record<string, unknown>) => {
    setBusy(true); setNote('');
    try { apply((await axios.post(`${API}/api/cloud-engine`, body)).data); }
    catch (e: any) { setNote(e?.response?.data?.error || 'Could not save'); }
    finally { setBusy(false); }
  };
  const test = async () => {
    setBusy(true); setNote('');
    try {
      const r = (await axios.post(`${API}/api/cloud-engine/test`)).data;
      setNote(r.ok ? 'Connected — the engine answered.' : `Failed: ${r.error || 'no answer'}`);
    } catch { setNote('Failed: could not reach the app'); }
    finally { setBusy(false); }
  };

  if (!st) return null;
  const pct = st.monthly_cap_photos > 0
    ? Math.min(100, (st.month_photos / st.monthly_cap_photos) * 100) : 0;

  return (
    <div className="flex flex-col gap-3 border-t border-line pt-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex flex-col">
          <span className="flex items-center gap-2 text-sm font-semibold text-ink">
            <Cpu size={14} strokeWidth={1.75} /> Cloud grading engine
          </span>
          <span className="text-xs text-ink-3">
            Grade on a cloud GPU — needs about 0.3 GB of laptop RAM, not 3.8 GB.
          </span>
        </div>
        <Switch
          checked={st.switch_on}
          disabled={busy}
          label="Grade on the cloud engine"
          onChange={(v: boolean) => save({ enabled: v })}
        />
      </div>

      {st.switch_on && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <Input aria-label="Engine URL" placeholder="https://…modal.run" value={url}
                   onChange={e => setUrl(e.target.value)} />
            <Button disabled={busy || url.trim() === st.url} onClick={() => save({ url: url.trim() })}>Save</Button>
          </div>
          <div className="flex items-center gap-2">
            <Input type="password" autoComplete="off" spellCheck={false} aria-label="Engine key"
                   placeholder={st.has_key ? `Key saved (…${st.key_last4}) — paste to replace` : 'Paste the engine key'}
                   value={key} onChange={e => setKey(e.target.value)} />
            <Button disabled={busy || !key.trim()} onClick={() => { save({ api_key: key.trim() }); setKey(''); }}>Save</Button>
          </div>
          <div className="flex items-center gap-2">
            <span className="shrink-0 text-xs text-ink-3">Monthly limit (photos)</span>
            <Input aria-label="Monthly photo limit, 0 for none" inputMode="numeric" value={cap}
                   onChange={e => setCap(e.target.value)} />
            <Button disabled={busy || !/^\d+$/.test(cap.trim()) || Number(cap) === st.monthly_cap_photos}
                    onClick={() => save({ monthly_cap_photos: Number(cap) })}>Set</Button>
          </div>
          {st.monthly_cap_photos > 0 && (
            <div className="h-1 w-full overflow-hidden rounded-full bg-well">
              <div className="h-full transition-[width] duration-slow ease"
                   style={{ width: `${pct}%`, background: pct >= 90 ? T.alarmWarn : T.ai }} />
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <Button size="sm" disabled={busy || !st.url} onClick={test}>Test connection</Button>
            <span className="t-num text-xs text-ink-3">
              {st.month_photos.toLocaleString()} photos this month
              {st.monthly_cap_photos > 0 ? ` / ${st.monthly_cap_photos.toLocaleString()}` : ' · no limit'}
            </span>
          </div>
          {st.cap_reached && (
            <div className="text-xs text-ink-3">
              Monthly limit reached — grading is back on this computer until you raise it.
            </div>
          )}
          <Switch
            checked={st.allow_local}
            disabled={busy}
            label="Also allow grading on this computer"
            description="Backup only. Loads AI models locally (about 3 GB of RAM). Off = nothing AI runs here."
            onChange={(v: boolean) => save({ allow_local: v })}
          />
          {note && <div className="text-xs text-ink-3">{note}</div>}
        </div>
      )}
    </div>
  );
}
