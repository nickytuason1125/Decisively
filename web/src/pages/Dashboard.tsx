import type { Session } from '@supabase/supabase-js';
import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_RATE_CARD, quoteTopup, type LedgerEntryType, type RateCard } from '../../../billing/shared/src/index.ts';
import { CopyButton, Notice, Page } from '../components/Chrome.tsx';
import { SignIn } from '../components/SignIn.tsx';
import { api, ApiFailure, fetchRateCard } from '../lib/api.ts';
import { supabase, useSession } from '../lib/auth.ts';
import {
  clearByok, keyProblem, loadByok, maskKey, PROVIDERS, saveByok, type ByokProvider, type ByokSettings,
} from '../lib/byok.ts';
import { formatUsd } from '../lib/savings.ts';

const ENTRY_LABEL: Record<LedgerEntryType, string> = {
  starter_grant: 'Starter credit',
  topup: 'Top-up',
  migration_bounty: 'Switching bonus',
  run_orchestration: 'Cull with your own key',
  run_managed_inference: 'Cull',
  contest_jury_audit: 'Contest jury pass',
  run_refund: 'Refund for a failed run',
};

interface LedgerRow { id: string; amount_cents: number; entry_type: LedgerEntryType; metadata: Record<string, unknown> | null; created_at: string }
interface TokenRow { id: string; label: string | null; last_used_at: string | null; created_at: string }

const when = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function Wallet({ session, card }: { session: Session; card: RateCard }) {
  const [balance, setBalance] = useState<number | null>(null);
  const [ledger, setLedger] = useState<LedgerRow[] | null>(null);
  const [busyPack, setBusyPack] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const returned = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('topup') : null;

  const load = useCallback(async () => {
    const sb = supabase();
    const [w, l] = await Promise.all([
      sb.from('wallets').select('balance_cents').maybeSingle(),
      sb.from('wallet_ledger').select('id,amount_cents,entry_type,metadata,created_at').order('created_at', { ascending: false }).limit(50),
    ]);
    if (w.error || l.error) { setError('Couldn’t load your wallet. Refresh to try again.'); return; }
    setBalance(w.data?.balance_cents ?? 0);
    setLedger((l.data ?? []) as LedgerRow[]);
  }, []);

  useEffect(() => {
    load();
    if (returned !== 'success') return;
    // The webhook may land a moment after Stripe redirects back.
    const t = setInterval(load, 4000);
    const stop = setTimeout(() => clearInterval(t), 60_000);
    return () => { clearInterval(t); clearTimeout(stop); };
  }, [load, returned]);

  const topUp = async (pack: number) => {
    setBusyPack(pack);
    setError(null);
    try {
      const r = await api<{ checkout_url: string }>('/v1/billing/checkout', {
        method: 'POST', token: session.access_token, body: JSON.stringify({ pack_cents: pack }),
      });
      location.assign(r.checkout_url);
    } catch (e) {
      setError(e instanceof ApiFailure ? e.message : 'Couldn’t open checkout. Try again.');
      setBusyPack(null);
    }
  };

  return (
    <>
      <section className="panel" aria-labelledby="bal-h">
        <h2 id="bal-h" className="sr-only">Balance</h2>
        <p className="quiet">Balance</p>
        <div className="balance" aria-live="polite">{balance === null ? '…' : formatUsd(balance)}</div>
        {returned === 'success' && <div style={{ marginTop: '1rem' }}><Notice kind="ok">Payment received. Your balance updates within a minute.</Notice></div>}
        {returned === 'cancelled' && <div style={{ marginTop: '1rem' }}><Notice>Checkout cancelled. Nothing was charged.</Notice></div>}
        <div className="packs">
          {card.topupPacksCents.map((pack) => {
            const q = quoteTopup(card, pack);
            return (
              <button key={pack} type="button" className="btn" disabled={busyPack !== null} onClick={() => topUp(pack)}>
                <span>Add {formatUsd(q.creditCents)}<small className="num">{formatUsd(q.chargeCents)} with the {formatUsd(q.feeCents)} payment fee</small></span>
              </button>
            );
          })}
        </div>
        <p className="quiet small" style={{ marginTop: '0.75rem' }}>Credit never expires. Payment is handled by Stripe.</p>
        {error && <div style={{ marginTop: '1rem' }}><Notice kind="error">{error}</Notice></div>}
      </section>

      <section className="panel" aria-labelledby="ledger-h">
        <h2 id="ledger-h">Activity</h2>
        {ledger === null ? <p className="quiet">Loading…</p> : ledger.length === 0 ? (
          <p className="quiet" style={{ marginTop: '1rem' }}>Nothing yet. Your first cull or top-up will show up here.</p>
        ) : (
          <div className="table-scroll" style={{ marginTop: '1rem' }}>
            <table className="ledger">
              <thead><tr><th scope="col">When</th><th scope="col">What</th><th scope="col">Photos</th><th scope="col" className="amt">Amount</th></tr></thead>
              <tbody>
                {ledger.map((r) => {
                  const photos = Number(r.metadata?.image_count);
                  return (
                    <tr key={r.id}>
                      <td>{when(r.created_at)}</td>
                      <td>{ENTRY_LABEL[r.entry_type] ?? r.entry_type}</td>
                      <td>{Number.isFinite(photos) && photos > 0 ? photos.toLocaleString('en-US') : ''}</td>
                      <td className={`amt ${r.amount_cents > 0 ? 'credit' : ''}`}>{r.amount_cents > 0 ? '+' : ''}{formatUsd(r.amount_cents)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function Tokens({ session }: { session: Session }) {
  const [rows, setRows] = useState<TokenRow[] | null>(null);
  const [label, setLabel] = useState('');
  const [fresh, setFresh] = useState<{ label: string; token: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase().from('api_tokens').select('id,label,last_used_at,created_at').order('created_at', { ascending: false });
    if (error) setError('Couldn’t load your tokens.');
    else setRows(data as TokenRow[]);
  }, []);
  useEffect(() => { load(); }, [load]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const r = await api<{ token: string; label: string }>('/v1/tokens', {
        method: 'POST', token: session.access_token, body: JSON.stringify({ label }),
      });
      setFresh({ label: r.label, token: r.token });
      setLabel('');
      load();
    } catch (err) {
      setError(err instanceof ApiFailure ? err.message : 'Couldn’t create the token.');
    }
  };

  const revoke = async (t: TokenRow) => {
    if (!confirm(`Revoke “${t.label ?? 'Untitled'}”? Anything using it stops working straight away.`)) return;
    const { error } = await supabase().from('api_tokens').delete().eq('id', t.id);
    if (error) setError('Couldn’t revoke the token.');
    else load();
  };

  return (
    <section className="panel" aria-labelledby="tok-h">
      <h2 id="tok-h">Access tokens</h2>
      <p style={{ marginTop: '0.75rem' }}>For the <code>firstcut</code> command line and AI agents. Set it as <code>FIRSTCUT_TOKEN</code>.</p>
      <form className="inline-form" style={{ marginTop: '1rem' }} onSubmit={create}>
        <label htmlFor="tok-label" className="sr-only">Token name</label>
        <input id="tok-label" type="text" placeholder="Name, e.g. Studio iMac" maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} />
        <button className="btn" disabled={!label.trim()}>Create token</button>
      </form>
      {fresh && (
        <div style={{ marginTop: '1rem' }}>
          <Notice kind="ok">
            <p><strong>{fresh.label}</strong> is ready. Copy it now: it won’t be shown again.</p>
            <div className="token-once" style={{ marginTop: '0.5rem' }}><code>{fresh.token}</code><CopyButton text={fresh.token} /></div>
          </Notice>
        </div>
      )}
      {error && <div style={{ marginTop: '1rem' }}><Notice kind="error">{error}</Notice></div>}
      {rows && rows.length > 0 && (
        <div className="table-scroll" style={{ marginTop: '1.25rem' }}>
          <table className="ledger">
            <thead><tr><th scope="col">Name</th><th scope="col">Created</th><th scope="col">Last used</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id}>
                  <td>{t.label ?? 'Untitled'}</td>
                  <td>{when(t.created_at)}</td>
                  <td>{t.last_used_at ? when(t.last_used_at) : 'Never'}</td>
                  <td className="amt"><button type="button" className="link-btn" onClick={() => revoke(t)}>Revoke<span className="sr-only"> {t.label}</span></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function AdvancedByok() {
  const [saved, setSaved] = useState<ByokSettings | null>(null);
  const [provider, setProvider] = useState<ByokProvider>('gemini');
  const [key, setKey] = useState('');
  const [autoFallback, setAutoFallback] = useState(true);
  const [remember, setRemember] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    const s = loadByok(sessionStorage, localStorage);
    setSaved(s);
    if (s) { setProvider(s.provider); setAutoFallback(s.autoFallback); setRemember(s.remember); }
  }, []);

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const p = keyProblem(provider, key);
    setProblem(p);
    if (p) return;
    const s = { provider, key, autoFallback, remember };
    saveByok(sessionStorage, localStorage, s);
    setSaved(s);
    setKey('');
  };

  return (
    <section className="panel">
      <details className="advanced">
        <summary>Advanced: use your own AI key</summary>
        <div className="stack" style={{ marginTop: '1rem', maxWidth: '36rem' }}>
          <p>
            Bring a Gemini, Anthropic or OpenRouter key and you pay that provider for the AI directly. Your wallet is still
            charged a smaller per-photo fee for the rest of the work.
          </p>
          <p className="quiet small">
            The key stays in this browser. It is sent only with a run you start, straight through to the provider, and
            Decisively never stores or logs it.
          </p>
          {saved && (
            <Notice kind="ok">
              Using your {PROVIDERS[saved.provider].label} key {maskKey(saved.key)}
              {saved.remember ? ', remembered on this device' : ', until you close this tab'}.{' '}
              <button type="button" className="link-btn" onClick={() => { clearByok(sessionStorage, localStorage); setSaved(null); }}>Remove it</button>
            </Notice>
          )}
          <form className="stack" onSubmit={save}>
            <div className="field">
              <label htmlFor="byok-provider">Provider</label>
              <select id="byok-provider" value={provider} onChange={(e) => setProvider(e.target.value as ByokProvider)}>
                {Object.entries(PROVIDERS).map(([id, p]) => <option key={id} value={id}>{p.label}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="byok-key">API key</label>
              <input id="byok-key" type="password" autoComplete="off" spellCheck={false} value={key}
                placeholder={`${PROVIDERS[provider].prefix}…`} onChange={(e) => setKey(e.target.value)}
                aria-describedby={problem ? 'byok-problem' : undefined} aria-invalid={Boolean(problem)} />
              {problem && <span id="byok-problem" className="flag">{problem}</span>}
            </div>
            <label className="toggle">
              <input type="checkbox" checked={autoFallback} onChange={(e) => setAutoFallback(e.target.checked)} />
              If my key hits its rate limit, finish the run with Decisively’s AI (charged to my wallet)
            </label>
            <label className="toggle">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              Remember on this device
            </label>
            <div><button className="btn">Save key</button></div>
          </form>
        </div>
      </details>
    </section>
  );
}

export function Dashboard() {
  const auth = useSession();
  const [card, setCard] = useState<RateCard>(DEFAULT_RATE_CARD);
  useEffect(() => { fetchRateCard().then(setCard); }, []);

  return (
    <Page id="dashboard">
      <div style={{ padding: '2rem 0 0', display: 'flex', alignItems: 'baseline', gap: '1.5rem', flexWrap: 'wrap' }}>
        <h1 style={{ fontSize: 'var(--t-h2)' }}>Your wallet</h1>
        {auth.status === 'signed-in' && (
          <span className="quiet small">
            {auth.session.user.email}.{' '}
            <button type="button" className="link-btn" onClick={() => supabase().auth.signOut()}>Sign out</button>
          </span>
        )}
      </div>
      {auth.status === 'loading' && <p className="quiet" style={{ marginTop: '2rem' }}>Loading…</p>}
      {auth.status === 'unconfigured' && <div style={{ marginTop: '2rem' }}><Notice kind="error">Sign-in isn’t set up on this copy of the site.</Notice></div>}
      {auth.status === 'signed-out' && (
        <div className="panel stack">
          <p>Sign in to see your balance, top up, and create access tokens.</p>
          <SignIn returnTo="/dashboard/" />
        </div>
      )}
      {auth.status === 'signed-in' && (
        <>
          <Wallet session={auth.session} card={card} />
          <Tokens session={auth.session} />
          <AdvancedByok />
        </>
      )}
    </Page>
  );
}
