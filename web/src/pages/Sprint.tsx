import type { Session } from '@supabase/supabase-js';
import { useEffect, useRef, useState } from 'react';
import { DEFAULT_RATE_CARD, quoteRun, type RateCard } from '../../../billing/shared/src/index.ts';
import { Notice, Page } from '../components/Chrome.tsx';
import { SignIn } from '../components/SignIn.tsx';
import { briefFor, contests, type Contest } from '../data/contests.ts';
import { api, apiRaw, ApiFailure, fetchRateCard } from '../lib/api.ts';
import { useSession } from '../lib/auth.ts';
import { loadByok, PROVIDERS, type ByokSettings } from '../lib/byok.ts';
import { bucketFor, complianceIssues, type Bucket, type ComplianceRules } from '../lib/grading.ts';
import { formatUsd } from '../lib/savings.ts';
import { pool, readSse } from '../lib/stream.ts';
import { drawReceipt, shareReceipt } from '../sprint/receipt.ts';
import type { EncodeResult } from '../sprint/webpWorker.ts';

export const MAX_SPRINT_PHOTOS = 300;
export const UPLOAD_STREAMS = 16;

type Mode = 'cull' | 'jury';
type Stage = 'pick' | 'preparing' | 'paying' | 'uploading' | 'grading' | 'done';

interface Photo {
  name: string;
  hash: string;
  blob: Blob;
  thumb: string;
  width: number; height: number; bytes: number; hasExif: boolean;
  key?: string;
  score?: number;
  bucket?: Bucket;
  note?: string;
  flags: string[];
  failed?: string;
}

interface Authorized { run_id: string; signed_permit: string; cost_cents: number; compliance_rules?: ComplianceRules }

const EYES: Record<string, string> = { soft: 'Eyes are slightly soft', missed: 'Focus missed the eyes' };

/** Encode on a small pool of workers, reporting progress as photos finish. */
async function encodeAll(files: File[], onDone: (n: number) => void): Promise<EncodeResult[]> {
  const lanes = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
  const workers = Array.from({ length: lanes }, () => new Worker(new URL('../sprint/webpWorker.ts', import.meta.url), { type: 'module' }));
  let done = 0;
  try {
    return await pool(files, lanes, (file, i) => new Promise<EncodeResult>((resolve) => {
      const w = workers[i % lanes];
      const onMsg = (e: MessageEvent<EncodeResult>) => {
        if (e.data.id !== i) return;
        w.removeEventListener('message', onMsg);
        onDone(++done);
        resolve(e.data);
      };
      w.addEventListener('message', onMsg);
      w.postMessage({ id: i, file });
    }));
  } finally {
    workers.forEach((w) => w.terminate());
  }
}

function SprintRun({ session, card }: { session: Session; card: RateCard }) {
  const [mode, setMode] = useState<Mode>('cull');
  const [contest, setContest] = useState<Contest>(contests()[0]);
  const [files, setFiles] = useState<File[]>([]);
  const [stage, setStage] = useState<Stage>('pick');
  const [progress, setProgress] = useState(0);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [cost, setCost] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [byok, setByok] = useState<ByokSettings | null>(null);
  const [fallbackNote, setFallbackNote] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ url: string; blob: Blob } | null>(null);
  const thumbs = useRef<string[]>([]);

  useEffect(() => { setByok(loadByok(sessionStorage, localStorage)); }, []);
  useEffect(() => () => thumbs.current.forEach((u) => URL.revokeObjectURL(u)), []);

  const useByok = mode === 'cull' && byok !== null;
  const n = files.length;
  const quote = n === 0 ? 0 : mode === 'jury'
    ? card.contest.singleFlatCents
    : quoteRun(card, { slot: 'workhorse', path: useByok ? 'byok' : 'managed', imageCount: n }).costCents;
  const tooMany = mode === 'jury' ? n > card.contest.singleMaxFrames : n > MAX_SPRINT_PHOTOS;
  const limit = mode === 'jury' ? card.contest.singleMaxFrames : MAX_SPRINT_PHOTOS;

  const reset = () => {
    thumbs.current.forEach((u) => URL.revokeObjectURL(u));
    thumbs.current = [];
    setFiles([]); setPhotos([]); setStage('pick'); setProgress(0); setError(null); setReceipt(null); setFallbackNote(null);
  };

  const run = async () => {
    setError(null);
    try {
      // 1. Shrink and hash on the phone. Nothing is charged until this works.
      setStage('preparing');
      const encoded = await encodeAll(files, (k) => setProgress(k / files.length));
      const ok: Photo[] = [];
      encoded.forEach((r, i) => {
        if (!r.ok) return;
        const thumb = URL.createObjectURL(r.blob);
        thumbs.current.push(thumb);
        ok.push({ name: files[i].name, hash: r.hash, blob: r.blob, thumb, width: r.width, height: r.height,
          bytes: r.bytes, hasExif: r.hasExif, flags: [] });
      });
      if (!ok.length) throw new ApiFailure('ENCODE', 0, 'None of these photos could be read. Try JPEG or HEIC files from your camera roll.');
      setPhotos(ok);

      // 2. Pay for the run.
      setStage('paying');
      const token = session.access_token;
      const auth: Authorized = mode === 'jury'
        ? await api('/v1/contest/match-brief', { method: 'POST', token, body: JSON.stringify({ brief: briefFor(contest, 'single'), frame_count: ok.length }) })
        : await api('/v1/runs/authorize', { method: 'POST', token, body: JSON.stringify({
          mode: 'cull', slot: 'workhorse', is_byok: useByok, image_count: ok.length, max_spend_cents: quote }) });
      setCost(auth.cost_cents);

      // 3. Upload what the server doesn't already have, 16 at a time.
      setStage('uploading');
      setProgress(0);
      const hashes = [...new Set(ok.map((p) => p.hash))];
      const pre = await api<{ frames: { blake3: string; cached: boolean; key: string; upload_url?: string }[] }>(
        '/v1/uploads/presign', { method: 'POST', token, body: JSON.stringify({ signed_permit: auth.signed_permit, hashes }) });
      const keyOf = new Map(pre.frames.map((f) => [f.blake3, f.key]));
      const todo = pre.frames.filter((f) => !f.cached);
      let sent = pre.frames.length - todo.length;
      setProgress(sent / pre.frames.length);
      await pool(todo, UPLOAD_STREAMS, async (f) => {
        const blob = ok.find((p) => p.hash === f.blake3)!.blob;
        const res = await fetch(f.upload_url!, { method: 'PUT', body: blob });
        if (!res.ok) throw new ApiFailure('UPLOAD', res.status, 'An upload failed. Check your connection and try again.');
        setProgress(++sent / pre.frames.length);
      });
      const withKeys = ok.map((p) => ({ ...p, key: keyOf.get(p.hash) }));
      setPhotos(withKeys);

      // 4. Grade, streaming results in as they arrive.
      setStage('grading');
      setProgress(0);
      const provider = useByok ? PROVIDERS[byok!.provider] : null;
      const res = await apiRaw('/v1/runs/grade-cloud', {
        method: 'POST', token, byokKey: useByok ? byok!.key : undefined,
        body: JSON.stringify({
          signed_permit: auth.signed_permit,
          keys: [...new Set(withKeys.map((p) => p.key!))],
          model: provider?.model ?? card.slots.workhorse.allowedModels[0],
          via: provider?.via,
          auto_fallback: useByok ? byok!.autoFallback : false,
        }),
      });
      const total = hashes.length;
      let seen = 0;
      for await (const ev of readSse(res.body!)) {
        const d = JSON.parse(ev.data);
        if (ev.event === 'score' || ev.event === 'error') {
          if (d.key) setProgress(++seen / total);
          setPhotos((ps) => ps.map((p) => {
            if (p.key !== d.key) return p;
            if (ev.event === 'error') return { ...p, failed: d.message };
            const flags = [EYES[d.eye_sharpness], ...(auth.compliance_rules ? complianceIssues(auth.compliance_rules, p) : [])].filter(Boolean) as string[];
            return { ...p, score: d.score, bucket: bucketFor(d.score), note: d.one_line, flags };
          }));
        } else if (ev.event === 'fallback') {
          setFallbackNote(`Your key hit its rate limit, so Decisively’s AI finished the run (${formatUsd(d.charged_cents)} extra).`);
        } else if (ev.event === 'refunded') {
          setCost((c) => Math.max(0, c - d.refunded_cents));
          setError('Most photos couldn’t be graded, so the run was refunded. Try again in a minute.');
        }
      }
      setStage('done');
    } catch (e) {
      setError(e instanceof ApiFailure
        ? (e.code === '402_INSUFFICIENT_WALLET' ? 'Not enough credit for this run. Top up in your wallet, then try again.' : e.message)
        : 'Something went wrong. Nothing was charged unless the run started.');
      setStage((s) => (s === 'grading' ? 'done' : 'pick'));
    }
  };

  const ranked = [...photos].sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  const keepers = photos.filter((p) => p.bucket === 'Strong').length;
  const busy = stage !== 'pick' && stage !== 'done';
  const stageText: Record<Stage, string> = {
    pick: '', preparing: 'Shrinking photos on your phone', paying: 'Starting the run',
    uploading: 'Uploading', grading: 'Grading', done: '',
  };

  return (
    <div className="sprint stack" style={{ ['--gap' as string]: '1.5rem', paddingTop: '2rem' }}>
      <h1 style={{ fontSize: 'var(--t-h2)' }}>Find the best ones, fast</h1>

      {stage === 'pick' && (
        <>
          <div className="seg" role="group" aria-label="What to do">
            <button type="button" aria-pressed={mode === 'cull'} onClick={() => setMode('cull')}>Pick the best</button>
            <button type="button" aria-pressed={mode === 'jury'} onClick={() => setMode('jury')}>Contest quick jury</button>
          </div>
          {mode === 'jury' && (
            <div className="field">
              <label htmlFor="contest">Judge against</label>
              <select id="contest" value={contest.contest_id} onChange={(e) => setContest(contests().find((c) => c.contest_id === e.target.value)!)}>
                {contests().map((c) => <option key={c.contest_id} value={c.contest_id}>{c.name}</option>)}
              </select>
            </div>
          )}
          <label className="drop">
            <strong>{n ? `${n} ${n === 1 ? 'photo' : 'photos'} chosen` : 'Choose photos'}</strong>
            <span className="quiet small">Up to {limit}. They’re shrunk on your phone before upload, about 45 KB each.</span>
            <input className="sr-only" type="file" accept="image/*" multiple onChange={(e) => setFiles([...(e.target.files ?? [])])} />
          </label>
          {n > 0 && (
            <>
              {tooMany
                ? <Notice kind="error">That’s {n} photos; this mode takes up to {limit}. Choose fewer.</Notice>
                : <p>{mode === 'jury' ? 'A quick jury pass' : `Grading ${n} ${n === 1 ? 'photo' : 'photos'}`} costs <strong className="num">{formatUsd(quote)}</strong>
                  {useByok ? ` with your ${PROVIDERS[byok!.provider].label} key` : ''}.</p>}
              <div><button type="button" className="btn btn-primary" disabled={tooMany} onClick={run}>
                {mode === 'jury' ? `Run the jury for ${formatUsd(quote)}` : `Grade for ${formatUsd(quote)}`}
              </button></div>
            </>
          )}
        </>
      )}

      {busy && (
        <div className="stack" aria-live="polite">
          <p>{stageText[stage]}…</p>
          <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} aria-label={stageText[stage]}>
            <div style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
        </div>
      )}

      {error && <Notice kind="error">{error}</Notice>}
      {fallbackNote && <Notice>{fallbackNote}</Notice>}

      {(stage === 'grading' || stage === 'done') && (
        <section aria-labelledby="results-h">
          <h2 id="results-h" style={{ fontSize: 'var(--t-h3)' }}>
            {stage === 'done' ? `${keepers} ${keepers === 1 ? 'keeper' : 'keepers'} out of ${photos.length}` : 'Results so far'}
          </h2>
          <ol className="results">
            {ranked.map((p, i) => (
              <li key={`${p.hash}-${i}`} className="result">
                <img src={p.thumb} alt={p.name} />
                <div>
                  {p.failed ? <span className="flag">{p.failed}</span> : p.bucket ? (
                    <><span className={`grade grade-${p.bucket}`}>{p.bucket}</span> <span className="quiet small num">{Math.round(p.score! * 100)}</span></>
                  ) : <span className="quiet">Waiting…</span>}
                  {p.note && <p className="small">{p.note}</p>}
                  {p.flags.map((f) => <p key={f} className="flag">{f}</p>)}
                  <p className="quiet small">{p.name}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}

      {stage === 'done' && (
        <div className="stack">
          {!receipt ? (
            <button type="button" className="btn" onClick={async () => {
              const blob = await drawReceipt({ photos: photos.length, keepers, costCents: cost, date: new Date() });
              setReceipt({ url: URL.createObjectURL(blob), blob });
            }}>Make a receipt to share</button>
          ) : (
            <>
              <img className="receipt-preview" src={receipt.url} alt={`Receipt: ${photos.length} photos graded for ${formatUsd(cost)}, ${keepers} keepers`} />
              <div><button type="button" className="btn btn-primary" onClick={() => shareReceipt(receipt.blob)}>Share receipt</button></div>
            </>
          )}
          <div><button type="button" className="link-btn" onClick={reset}>Start another sprint</button></div>
        </div>
      )}
    </div>
  );
}

export function Sprint() {
  const auth = useSession();
  const [card, setCard] = useState<RateCard>(DEFAULT_RATE_CARD);
  useEffect(() => { fetchRateCard().then(setCard); }, []);
  return (
    <Page id="sprint">
      {auth.status === 'loading' && <p className="quiet" style={{ marginTop: '2rem' }}>Loading…</p>}
      {auth.status === 'unconfigured' && <div style={{ marginTop: '2rem' }}><Notice kind="error">Sign-in isn’t set up on this copy of the site.</Notice></div>}
      {auth.status === 'signed-out' && (
        <div className="sprint stack" style={{ paddingTop: '2rem' }}>
          <h1 style={{ fontSize: 'var(--t-h2)' }}>Find the best ones, fast</h1>
          <p>Grade photos straight from your phone: a same-day teaser for a client, or a quick check before a contest deadline. Sign in to use your wallet.</p>
          <SignIn returnTo="/sprint/" />
        </div>
      )}
      {auth.status === 'signed-in' && <SprintRun session={auth.session} card={card} />}
    </Page>
  );
}
