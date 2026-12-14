import { useEffect, useState } from 'react';
import axios from 'axios';
import { Cloud, CheckCircle2, AlertCircle } from 'lucide-react';
import { API } from '../lib/api';
import { Button } from './ui/Button';
import { Input } from './ui/Inputs';
import { Switch } from './ui/Switch';
import { T } from '../theme/tokens';

/* Cloud model (pay per use) — the one switch that moves every LLM job (Deep
 * Grade, critiques, Story Mode, the Jury) to a hosted model via OpenRouter.
 *
 * The key is write-only from here: the server stores it in cache/cloud_llm.json
 * and only ever sends back its last four characters. Off by default; when off
 * the app makes no network calls and every job runs on the local models.
 */

export interface CloudStatusSummary {
  active: boolean;
  model: string;
  enabled: boolean;
  has_key: boolean;
  month_usd: number;
  monthly_cap_usd: number;
  requests: number;
}

interface CloudStatus {
  enabled: boolean;
  active: boolean;
  has_key: boolean;
  key_hint: string;
  model: string;
  key_encrypted: boolean;
  monthly_cap_usd: number;
  month_usd: number;
  last_error: string | null;
  usage: { requests: number; cost_usd: number };
}

export function CloudLLMSettings({
  onStatus,
  standalone = false,
}: {
  onStatus?: (s: CloudStatusSummary) => void;
  standalone?: boolean;
}) {
  const [st, setSt] = useState<CloudStatus | null>(null);
  const [key, setKey] = useState('');
  const [model, setModel] = useState('');
  const [cap, setCap] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string>('');

  const load = () =>
    axios.get(`${API}/api/cloud-llm`)
      .then(r => { setSt(r.data); setModel(r.data.model); setCap(String(r.data.monthly_cap_usd)); })
      .catch(() => setSt(null));
  useEffect(() => { load(); }, []);
  useEffect(() => {
    if (!st) return;
    onStatus?.({
      active: st.active,
      model: st.model,
      enabled: st.enabled,
      has_key: st.has_key,
      month_usd: st.month_usd,
      monthly_cap_usd: st.monthly_cap_usd,
      requests: st.usage?.requests ?? 0,
    });
  }, [st?.active, st?.model, st?.enabled, st?.has_key, st?.month_usd, st?.monthly_cap_usd, st?.usage?.requests]);

  const save = async (patch: Record<string, unknown>) => {
    setBusy(true);
    try {
      const r = await axios.post(`${API}/api/cloud-llm`, patch);
      setSt(r.data);
      setNote('');
    } catch {
      setNote('Could not save the setting.');
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    setNote('Testing…');
    try {
      const r = await axios.post(`${API}/api/cloud-llm/test`);
      setNote(r.data.ok ? 'Connected — cloud engine answered.' : `Failed: ${r.data.error}`);
    } catch {
      setNote('Test request failed.');
    } finally {
      setBusy(false);
      load();
    }
  };

  if (!st) return null;

  const spendPct = st.monthly_cap_usd > 0
    ? Math.min(100, Math.round((st.month_usd / st.monthly_cap_usd) * 100))
    : 0;

  return (
    <div className={standalone ? 'flex flex-col gap-3' : 'flex flex-col gap-2 pt-3 border-t border-line'}>
      <Switch
        checked={st.enabled}
        disabled={busy}
        onChange={on => save({ enabled: on })}
        title="Runs Deep Grade, critiques, and Story in the cloud, billed per use. Photos leave as small JPEGs without EXIF; RAW files never leave."
        label="Cloud processing (pay per use)"
        description={
          <>
            On: Deep Grade, critiques, and Story run in the cloud with zero extra memory on this computer.
            Off: local grading still works; Deep Grade, critiques, and Story are unavailable.
          </>
        }
      />

      {st.enabled && (
        <div
          className="flex flex-col gap-2"
          style={standalone ? undefined : { marginTop: 4, marginLeft: 'calc(var(--w-switch) + var(--sp-3))' }}
        >
          {/* Connection status strip */}
          <div className="flex items-center justify-between gap-2 rounded-sm border border-line bg-well px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              {st.active ? (
                <CheckCircle2 size={13} style={{ color: T.gradeStrong, flexShrink: 0 }} />
              ) : (
                <AlertCircle size={13} style={{ color: T.alarmWarn, flexShrink: 0 }} />
              )}
              <span className="truncate text-xs text-ink-2">
                {st.active
                  ? 'Cloud engine connected'
                  : st.has_key
                    ? 'Key saved — check budget cap or test connection'
                    : 'Paste your API key to activate'}
              </span>
            </div>
            <Cloud size={12} className="shrink-0 text-ink-4" />
          </div>

          <div className="flex gap-2">
            <Input
              type="password"
              autoComplete="off"
              spellCheck={false}
              aria-label="Cloud API key"
              placeholder={
                st.has_key
                  ? `Key saved (${st.key_hint})${st.key_encrypted ? ', encrypted' : ''} — paste to replace`
                  : 'Paste your API key'
              }
              value={key}
              onChange={e => setKey(e.target.value)}
            />
            <Button
              disabled={busy || !key.trim()}
              onClick={() => { save({ api_key: key.trim() }); setKey(''); }}
            >
              Save
            </Button>
          </div>

          <div className="flex items-center gap-2">
            <span className="shrink-0 text-xs text-ink-3">Monthly limit $</span>
            <Input
              aria-label="Monthly spending limit in US dollars"
              inputMode="decimal"
              value={cap}
              onChange={e => setCap(e.target.value)}
            />
            <Button
              disabled={busy || !/^\d+(\.\d{1,2})?$/.test(cap.trim()) || Number(cap) === st.monthly_cap_usd}
              onClick={() => save({ monthly_cap_usd: Number(cap) })}
            >
              Set
            </Button>
          </div>

          {/* Spend meter */}
          {st.monthly_cap_usd > 0 && (
            <div className="flex flex-col gap-1">
              <div className="h-1 w-full overflow-hidden rounded-full bg-well">
                <div
                  className="h-full transition-[width] duration-slow ease"
                  style={{
                    width: `${spendPct}%`,
                    background: spendPct >= 90 ? T.alarmWarn : T.ai,
                  }}
                />
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-2">
            <Button size="sm" disabled={busy || !st.has_key} onClick={test}>
              Test connection
            </Button>
            <span className="t-num text-xs text-ink-3">
              {st.monthly_cap_usd > 0
                ? `~${Math.max(0, Math.floor(Math.max(0, st.monthly_cap_usd - st.month_usd) / 0.005)).toLocaleString()} photos left`
                : 'Unlimited'}
              {' · '}${st.month_usd.toFixed(2)}
              {st.monthly_cap_usd > 0 ? ` / $${st.monthly_cap_usd.toFixed(2)}` : ''}
            </span>
          </div>

          {(note || st.last_error) && (
            <div className="text-xs text-ink-3">{note || `Last error: ${st.last_error}`}</div>
          )}
        </div>
      )}
    </div>
  );
}
