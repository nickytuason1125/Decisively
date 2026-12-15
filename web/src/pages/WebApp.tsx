import type { Session } from '@supabase/supabase-js';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { DEFAULT_RATE_CARD, quoteRun, type RateCard } from '../../../billing/shared/src/index.ts';
import {
  counts, demoScore, exportCsv, exportNames, gradeOf, parseMarks, step, view, withMark,
  type Filter, type LibPhoto, type Marks, type SortKey,
} from '../app/library.ts';
import { exifRows, type Exif } from '../app/exif.ts';
import { drawSlide, SHAPES, type SlideShape } from '../app/slide.ts';
import { dominantTones, inkOn } from '../app/tones.ts';
import { Mark } from '../components/Chrome.tsx';
import { SignIn } from '../components/SignIn.tsx';
import { api, apiRaw, ApiFailure, fetchRateCard } from '../lib/api.ts';
import { authConfigured, useSession } from '../lib/auth.ts';
import { loadByok, PROVIDERS, type ByokSettings } from '../lib/byok.ts';
import { BRAND } from '../lib/config.ts';
import { bucketFor, type Bucket } from '../lib/grading.ts';
import { formatUsd } from '../lib/savings.ts';
import { pool, readSse } from '../lib/stream.ts';
import { encodeAll } from '../sprint/encodeAll.ts';

const MAX_PHOTOS = 300;
const UPLOAD_STREAMS = 16;
const MARKS_KEY = 'decisively.marks.v1';
const EYES: Record<string, string> = { soft: 'Eyes are slightly soft', missed: 'Focus missed the eyes' };

interface Item extends LibPhoto { thumb: string; width: number; height: number; key?: string; exif?: Exif | null }
type Stage = 'idle' | 'preparing' | 'paying' | 'uploading' | 'grading';
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'Strong', label: 'Strong' }, { id: 'Mid', label: 'Mid' },
  { id: 'Weak', label: 'Weak' }, { id: 'ungraded', label: 'Ungraded' },
];
const STAGE_TEXT: Record<Stage, string> = {
  idle: '', preparing: 'Shrinking photos', paying: 'Starting', uploading: 'Uploading', grading: 'Grading',
};

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function useMarks(): [Marks, (hash: string, patch: Parameters<typeof withMark>[2]) => void] {
  const [marks, setMarks] = useState<Marks>({});
  useEffect(() => { setMarks(parseMarks(localStorage.getItem(MARKS_KEY))); }, []);
  const set = useCallback((hash: string, patch: Parameters<typeof withMark>[2]) => {
    setMarks((m) => {
      const next = withMark(m, hash, patch);
      try { localStorage.setItem(MARKS_KEY, JSON.stringify(next)); } catch { /* storage full or blocked: marks last for this visit */ }
      return next;
    });
  }, []);
  return [marks, set];
}

interface Props { session: Session | null; card: RateCard; demo: boolean }

function Workspace({ session, card, demo }: Props) {
  const [items, setItems] = useState<Item[]>([]);
  const [stage, setStage] = useState<Stage>('idle');
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<SortKey>('score');
  const [open, setOpen] = useState<string | null>(null);
  const [cost, setCost] = useState(0);
  const [hot, setHot] = useState(false);
  const [byok, setByok] = useState<ByokSettings | null>(null);
  const [marks, setMark] = useMarks();
  const urls = useRef<string[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const dirInput = useRef<HTMLInputElement>(null);

  useEffect(() => { setByok(loadByok(sessionStorage, localStorage)); }, []);
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);

  const busy = stage !== 'idle';
  const shown = useMemo(() => view(items, marks, filter, sort), [items, marks, filter, sort]);
  const tally = useMemo(() => counts(items, marks), [items, marks]);
  const openIndex = open === null ? -1 : shown.findIndex((p) => p.hash === open);
  const current = openIndex >= 0 ? (shown[openIndex] as Item) : null;
  const currentThumb = current ? (current as Item).thumb : null;
  useEffect(() => {
    setTones([]);
    if (!currentThumb) return;
    let live = true;
    const img = new Image();
    img.onload = () => {
      if (!live) return;
      const c = document.createElement('canvas'); c.width = 64; c.height = Math.max(1, Math.round((64 * img.naturalHeight) / img.naturalWidth));
      const g = c.getContext('2d', { willReadFrequently: true })!;
      g.drawImage(img, 0, 0, c.width, c.height);
      setTones(dominantTones(g.getImageData(0, 0, c.width, c.height).data, 5));
    };
    img.src = currentThumb;
    return () => { live = false; };
  }, [currentThumb]);

  const copyTone = (hex: string) => { void navigator.clipboard?.writeText(hex); setCopied(hex); setTimeout(() => setCopied(null), 1200); };
  const saveSlide = async () => {
    if (!current) return;
    try {
      const blob = await drawSlide(await (await fetch((current as Item).thumb)).blob(), shape, tones, (current as Item).exif ?? null, current.name);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = `${current.name.replace(/\.[^.]+$/, '')}-${shape}.png`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { setError('Could not make the slide. Try another photo.'); }
  };
  const ungraded = items.filter((p) => p.score === undefined && !p.failed).length;
  const [tones, setTones] = useState<string[]>([]);
  const [shape, setShape] = useState<SlideShape>('portrait');
  const [copied, setCopied] = useState<string | null>(null);
  const useByok = byok !== null;
  const quote = ungraded === 0 ? 0 : quoteRun(card, { slot: 'workhorse', path: useByok ? 'byok' : 'managed', imageCount: ungraded }).costCents;

  const take = async (picked: File[]) => {
    const files = picked.filter((f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif|avif)$/i.test(f.name));
    if (!files.length) { setError('No photos in that selection. Try JPEG, PNG, WebP or HEIC files.'); return; }
    setError(null); setNotice(null);
    const room = MAX_PHOTOS - items.length;
    if (room <= 0) { setError(`The web app holds ${MAX_PHOTOS} photos at a time. Clear some to add more.`); return; }
    const batch = files.slice(0, room);
    if (files.length > room) setNotice(`Added ${room} of ${files.length} photos; the web app holds ${MAX_PHOTOS} at a time.`);
    setStage('preparing'); setProgress(0);
    try {
      const encoded = await encodeAll(batch, (k) => setProgress(k / batch.length));
      const known = new Set(items.map((p) => p.hash));
      const fresh: Item[] = [];
      encoded.forEach((r, i) => {
        if (!r.ok || known.has(r.hash)) return;
        known.add(r.hash);
        const thumb = URL.createObjectURL(r.blob);
        urls.current.push(thumb);
        fresh.push({ hash: r.hash, name: batch[i].name, thumb, width: r.width, height: r.height, flags: [], exif: r.exif });
      });
      if (!fresh.length) setError('Those photos could not be read, or are already here.');
      setItems((cur) => [...cur, ...fresh]);
    } finally { setStage('idle'); }
  };

  const grade = async () => {
    const todo = items.filter((p) => p.score === undefined && !p.failed);
    if (!todo.length) return;
    setError(null); setNotice(null);
    if (demo || !session) {
      setStage('grading'); setProgress(0);
      let k = 0;
      for (const p of todo) {
        await new Promise((r) => setTimeout(r, 25));
        setItems((cur) => cur.map((x) => (x.hash === p.hash ? { ...x, score: demoScore(p.hash), demo: true, note: 'Demo score. Sign in to get a real grade.' } : x)));
        setProgress(++k / todo.length);
      }
      setStage('idle');
      return;
    }
    try {
      setStage('paying');
      const token = session.access_token;
      const auth = await api<{ run_id: string; signed_permit: string; cost_cents: number }>('/v1/runs/authorize', {
        method: 'POST', token,
        body: JSON.stringify({ mode: 'cull', slot: 'workhorse', is_byok: useByok, image_count: todo.length, max_spend_cents: quote }),
      });
      setCost((c) => c + auth.cost_cents);

      setStage('uploading'); setProgress(0);
      const pre = await api<{ frames: { blake3: string; cached: boolean; key: string; upload_url?: string }[] }>('/v1/uploads/presign', {
        method: 'POST', token, body: JSON.stringify({ signed_permit: auth.signed_permit, hashes: todo.map((p) => p.hash) }),
      });
      const keyOf = new Map(pre.frames.map((f) => [f.blake3, f.key]));
      const blobs = new Map<string, Blob>();
      await Promise.all(todo.map(async (p) => blobs.set(p.hash, await (await fetch(p.thumb)).blob())));
      const send = pre.frames.filter((f) => !f.cached);
      let sent = pre.frames.length - send.length;
      setProgress(sent / pre.frames.length);
      await pool(send, UPLOAD_STREAMS, async (f) => {
        const res = await fetch(f.upload_url!, { method: 'PUT', body: blobs.get(f.blake3) });
        if (!res.ok) throw new ApiFailure('UPLOAD', res.status, 'An upload failed. Check your connection and try again.');
        setProgress(++sent / pre.frames.length);
      });
      setItems((cur) => cur.map((x) => ({ ...x, key: keyOf.get(x.hash) ?? x.key })));

      setStage('grading'); setProgress(0);
      const provider = useByok ? PROVIDERS[byok!.provider] : null;
      const res = await apiRaw('/v1/runs/grade-cloud', {
        method: 'POST', token, byokKey: useByok ? byok!.key : undefined,
        body: JSON.stringify({
          signed_permit: auth.signed_permit, keys: [...new Set(todo.map((p) => keyOf.get(p.hash)!))],
          model: provider?.model ?? card.slots.workhorse.allowedModels[0], via: provider?.via,
          auto_fallback: useByok ? byok!.autoFallback : false,
        }),
      });
      let seen = 0;
      for await (const ev of readSse(res.body!)) {
        const d = JSON.parse(ev.data);
        if (ev.event === 'score' || ev.event === 'error') {
          if (d.key) setProgress(++seen / todo.length);
          setItems((cur) => cur.map((x) => {
            if (x.key !== d.key) return x;
            if (ev.event === 'error') return { ...x, failed: d.message };
            return { ...x, score: d.score, note: d.one_line, flags: [EYES[d.eye_sharpness]].filter(Boolean) as string[] };
          }));
        } else if (ev.event === 'fallback') {
          setNotice(`Your key hit its rate limit, so Decisively’s AI finished the run (${formatUsd(d.charged_cents)} extra).`);
        } else if (ev.event === 'refunded') {
          setCost((c) => Math.max(0, c - d.refunded_cents));
          setError('Most photos couldn’t be graded, so the run was refunded. Try again in a minute.');
        }
      }
    } catch (e) {
      setError(e instanceof ApiFailure
        ? (e.code === '402_INSUFFICIENT_WALLET' ? 'Not enough credit for this run. Top up in your wallet, then try again.' : e.message)
        : 'Something went wrong. Nothing was charged unless the run started.');
    } finally { setStage('idle'); }
  };

  const clearAll = () => {
    urls.current.forEach((u) => URL.revokeObjectURL(u)); urls.current = [];
    setItems([]); setOpen(null); setProgress(0); setCost(0); setError(null); setNotice(null); setFilter('all');
  };

  // Keyboard: arrows move, 1-5 stars, S/M/W teach, Esc closes, G grades.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.matches('input, select, textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'g' && !busy && open === null) { void grade(); return; }
      if (!current) return;
      if (k === 'escape') setOpen(null);
      else if (k === 'arrowright') setOpen(shown[step(openIndex, 1, shown.length)].hash);
      else if (k === 'arrowleft') setOpen(shown[step(openIndex, -1, shown.length)].hash);
      else if (/^[1-5]$/.test(k)) setMark(current.hash, { stars: marks[current.hash]?.stars === Number(k) ? null : Number(k) });
      else if (k === 's' || k === 'm' || k === 'w') {
        const b: Bucket = k === 's' ? 'Strong' : k === 'm' ? 'Mid' : 'Weak';
        setMark(current.hash, { taught: marks[current.hash]?.taught === b ? null : b });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const onDrop = (e: DragEvent) => { e.preventDefault(); setHot(false); void take([...e.dataTransfer.files]); };
  const empty = items.length === 0;
  const hint = demo ? 'Demo' : useByok ? `Your ${PROVIDERS[byok!.provider].label} key` : 'Wallet credit';

  return (
    <div className="wa" onDragOver={(e) => { e.preventDefault(); setHot(true); }} onDragLeave={() => setHot(false)} onDrop={onDrop}>
      <header className="wa-top">
        <a className="wa-brand" href="/"><Mark />{BRAND}</a>
        {!empty && (
          <div className="wa-filters" role="group" aria-label="Show">
            {FILTERS.map((f) => (
              <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
                {f.label}<span className="num">{tally[f.id]}</span>
              </button>
            ))}
          </div>
        )}
        <div className="wa-right">
          {!empty && (
            <>
              <label className="wa-sort">Sort
                <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
                  <option value="score">Best first</option><option value="stars">Stars</option><option value="name">Filename</option>
                </select>
              </label>
              <details className="wa-menu">
                <summary>Export</summary>
                <div>
                  <button type="button" onClick={() => download('decisively-picks.csv', exportCsv(shown, marks), 'text/csv')}>Shown photos as CSV</button>
                  <button type="button" onClick={() => download('decisively-strong.txt', exportNames(view(items, marks, 'Strong', 'score')), 'text/plain')}>Strong filenames (.txt)</button>
                  <button type="button" onClick={() => navigator.clipboard?.writeText(exportNames(view(items, marks, 'Strong', 'score')))}>Copy Strong filenames</button>
                </div>
              </details>
              <button type="button" className="wa-btn" onClick={() => fileInput.current?.click()} disabled={busy}>Add photos</button>
              <button type="button" className="wa-btn wa-primary" onClick={grade} disabled={busy || ungraded === 0}>
                {busy ? `${STAGE_TEXT[stage]}…` : ungraded === 0 ? 'All graded' : demo ? `Demo-grade ${ungraded}` : `Grade ${ungraded} · ${formatUsd(quote)}`}
              </button>
            </>
          )}
        </div>
      </header>

      {busy && <div className="wa-bar" role="progressbar" aria-label={STAGE_TEXT[stage]} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}><div style={{ width: `${Math.round(progress * 100)}%` }} /></div>}
      {(error || notice) && <p className={`wa-msg${error ? ' wa-err' : ''}`} role="status">{error ?? notice}</p>}

      <input ref={fileInput} className="sr-only" type="file" accept="image/*" multiple
        onChange={(e) => { void take([...(e.target.files ?? [])]); e.target.value = ''; }} />
      <input ref={dirInput} className="sr-only" type="file" multiple
        {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
        onChange={(e) => { void take([...(e.target.files ?? [])]); e.target.value = ''; }} />

      {empty ? (
        <main className="wa-empty">
          <div className={`wa-drop${hot ? ' hot' : ''}`}>
            <h1>Drop a shoot here</h1>
            <p>Photos are shrunk in your browser and stay there. Only the small copies are sent for grading.</p>
            <div className="wa-actions">
              <button type="button" className="wa-btn wa-primary" onClick={() => dirInput.current?.click()} disabled={busy}>Choose a folder</button>
              <button type="button" className="wa-btn" onClick={() => fileInput.current?.click()} disabled={busy}>Choose photos</button>
            </div>
            <p className="wa-fine">{hint} · up to {MAX_PHOTOS} photos at a time{demo ? ' · demo scores are placeholders, not real grades' : ''}</p>
          </div>
        </main>
      ) : (
        <main className="wa-grid-wrap">
          {shown.length === 0 && <p className="wa-none">No photos match this filter.</p>}
          <ul className="wa-grid">
            {(shown as Item[]).map((p) => {
              const g = gradeOf(p, marks);
              const stars = marks[p.hash]?.stars ?? 0;
              return (
                <li key={p.hash}>
                  <button type="button" className="wa-cell" onClick={() => setOpen(p.hash)} aria-label={`${p.name}${g ? `, ${g}` : ', not graded'}`}>
                    <img src={p.thumb} alt="" loading="lazy" style={{ aspectRatio: `${p.width} / ${p.height}` }} />
                    <span className={`wa-badge${g ? ` g-${g}` : ''}`}>{p.failed ? 'Failed' : g ?? '—'}{p.demo ? ' · demo' : ''}</span>
                    {stars > 0 && <span className="wa-stars" aria-hidden="true">{'★'.repeat(stars)}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </main>
      )}

      {!empty && (
        <footer className="wa-foot">
          <span>{items.length} photos · {tally.Strong} Strong · {tally.Mid} Mid · {tally.Weak} Weak{cost > 0 ? ` · spent ${formatUsd(cost)}` : ''}</span>
          <span><button type="button" className="wa-link" onClick={() => dirInput.current?.click()} disabled={busy}>Add a folder</button>
            <button type="button" className="wa-link" onClick={clearAll} disabled={busy}>Clear all</button></span>
        </footer>
      )}

      {current && (
        <div className="wa-loupe" role="dialog" aria-modal="true" aria-label={current.name}>
          <button type="button" className="wa-close" autoFocus onClick={() => setOpen(null)} aria-label="Close (Esc)">×</button>
          <button type="button" className="wa-nav wa-prev" onClick={() => setOpen(shown[step(openIndex, -1, shown.length)].hash)} disabled={openIndex === 0} aria-label="Previous">‹</button>
          <img src={(current as Item).thumb} alt={current.name} />
          <button type="button" className="wa-nav wa-next" onClick={() => setOpen(shown[step(openIndex, 1, shown.length)].hash)} disabled={openIndex === shown.length - 1} aria-label="Next">›</button>
          <aside>
            <h2>{current.name}</h2>
            <p className="wa-fine">{openIndex + 1} of {shown.length}</p>
            {current.score !== undefined && (
              <p className="wa-score"><span className={`g-${bucketFor(current.score)}`}>{bucketFor(current.score)}</span> <span className="num">{Math.round(current.score * 100)}</span>{current.demo && <em> demo</em>}</p>
            )}
            {current.note && <p>{current.note}</p>}
            {current.failed && <p className="wa-err">{current.failed}</p>}
            {current.flags.map((f) => <p key={f} className="wa-flag">{f}</p>)}
            {exifRows((current as Item).exif).length > 0 && (
              <dl className="wa-exif">{exifRows((current as Item).exif).map((r) => <div key={r.label}><dt>{r.label}</dt><dd>{r.value}</dd></div>)}</dl>
            )}
            {tones.length > 0 && (
              <div className="wa-tones" role="group" aria-label="Tones in this frame">
                <span>Tones in this frame</span>
                <div>{tones.map((t) => (
                  <button key={t} type="button" style={{ background: t, color: inkOn(t) }} onClick={() => copyTone(t)} title="Copy colour">{copied === t ? 'Copied' : t}</button>
                ))}</div>
              </div>
            )}
            <div className="wa-teach" role="group" aria-label="Teach the grade">
              <span>Your grade</span>
              {(['Strong', 'Mid', 'Weak'] as Bucket[]).map((b) => (
                <button key={b} type="button" aria-pressed={marks[current.hash]?.taught === b} className={`g-${b}`}
                  onClick={() => setMark(current.hash, { taught: marks[current.hash]?.taught === b ? null : b })}>{b}</button>
              ))}
            </div>
            <div className="wa-starrow" role="group" aria-label="Stars (for sorting only)">
              <span>Stars</span>
              {[1, 2, 3, 4, 5].map((n) => (
                <button key={n} type="button" aria-label={`${n} star${n > 1 ? 's' : ''}`} aria-pressed={(marks[current.hash]?.stars ?? 0) >= n}
                  onClick={() => setMark(current.hash, { stars: marks[current.hash]?.stars === n ? null : n })}>★</button>
              ))}
            </div>
            <div className="wa-slide">
              <span>Share slide</span>
              <select value={shape} onChange={(e) => setShape(e.target.value as SlideShape)} aria-label="Slide shape">
                {(Object.keys(SHAPES) as SlideShape[]).map((k) => <option key={k} value={k}>{SHAPES[k].label}</option>)}
              </select>
              <button type="button" className="wa-btn" onClick={saveSlide}>Save PNG</button>
            </div>
            <p className="wa-fine">Stars sort and filter; they never change a grade. Keys: ← → move · 1–5 stars · S M W grade · Esc close</p>
          </aside>
        </div>
      )}
      {hot && <div className="wa-hot">Drop to add</div>}
    </div>
  );
}

export function WebApp() {
  const auth = useSession();
  const [card, setCard] = useState<RateCard>(DEFAULT_RATE_CARD);
  const [demo, setDemo] = useState(false);
  useEffect(() => { fetchRateCard().then(setCard); }, []);
  useEffect(() => { if (new URLSearchParams(location.search).has('demo')) setDemo(true); }, []);

  if (auth.status === 'signed-in') return <Workspace session={auth.session} card={card} demo={false} />;
  if (demo) return <Workspace session={null} card={card} demo />;
  return (
    <div className="wa wa-gate">
      <main className="wa-empty">
        <div className="wa-drop">
          <a className="wa-brand" href="/"><Mark />{BRAND}</a>
          <h1>Cull a shoot in your browser</h1>
          {auth.status === 'loading' ? <p>Loading…</p> : authConfigured() ? (
            <><p>Sign in to grade with your wallet or your own AI key.</p><SignIn returnTo="/app/" /></>
          ) : <p>Sign-in isn’t switched on for this copy yet.</p>}
          <div className="wa-actions"><button type="button" className="wa-btn" onClick={() => setDemo(true)}>Try the demo, no account</button></div>
          <p className="wa-fine">The demo shows the interface with placeholder scores. It does not grade your photos.</p>
        </div>
      </main>
    </div>
  );
}
