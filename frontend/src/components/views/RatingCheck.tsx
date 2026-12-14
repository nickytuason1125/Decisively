import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import { Segmented } from '../ui/Segmented';
import { API, photoUrl, thumbUrl } from '../../lib/api';

/* Rating check — the grader's accuracy against YOUR stars, and the tool that
 * measures how consistent those stars are (2026-11-11).
 *
 *   Accuracy  /api/calibration/scorecard: held-out by shoot-day, so the
 *             numbers describe shoots the grader was not fitted on.
 *   Re-rate   the standard rater protocol: reference photos per star level
 *             first, then a blind repeat of photos you rated before (your old
 *             stars are never sent to the page). Answers go to a separate
 *             file; your real ratings are untouched.
 */

type Fitter = { name: string; balanced: number; ci: [number, number]; qwk: number;
  recall: { Weak: number | null; Mid: number | null; Strong: number | null }; agree: number };
type Consistency = { n: number; exact_star: number; within_one: number; star_qwk: number;
  grade_agree: number; grade_qwk: number };
type Score = {
  n: number; shoot_days: number; counts: { Weak: number; Mid: number; Strong: number };
  weak_measurable: boolean; spearman: number; lines: { strong: number; mid: number };
  fitters: Fitter[]; v2_vs_defaults_ci: [number, number];
  keeper: { ece: number; bins: { lo: number; hi: number; n: number; said: number; actual: number }[] };
  oot: { shoot: string; date: string | null; n: number; balanced: number | null; agree: number | null }[];
  retest: Consistency | null; seconds: number; quick: boolean;
};
type Session = { paths: string[]; anchors: Record<string, string[]>; meaning: Record<string, string>;
  answers: Record<string, number>; done: number; result: Consistency | null };

const pct = (x: number | null | undefined) => (x == null ? '—' : `${Math.round(x * 100)}%`);
const name = (p: string) => p.split(/[\\/]/).pop() || p;

export function RatingCheck({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<'accuracy' | 'rerate'>('accuracy');
  return (
    <Modal title="Rating check" width={980} onClose={onClose}
      subtitle="How closely grades match your stars, and how consistent your stars are.">
      <div className="py-2">
        <Segmented<'accuracy' | 'rerate'> value={tab} onChange={v => setTab(v)} options={[
          { value: 'accuracy', label: 'Accuracy' },
          { value: 'rerate', label: 'Re-rate blind' },
        ]}/>
      </div>
      {tab === 'accuracy' ? <Accuracy onRerate={() => setTab('rerate')}/> : <Rerate/>}
    </Modal>
  );
}

function Accuracy({ onRerate }: { onRerate: () => void }) {
  const [d, setD] = useState<Score | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (full: boolean) => {
    setBusy(true); setErr(null);
    try { setD((await axios.get(`${API}/api/calibration/scorecard`, { params: { full } })).data); }
    catch (e: any) { setErr(e?.response?.data?.detail || 'Could not measure. Is the server running?'); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { void load(false); }, [load]);

  if (err) return <p className="py-4 text-sm text-ink-2">{err}</p>;
  if (!d) return <p className="py-4 text-sm text-ink-3">Measuring against your ratings…</p>;
  const ship = d.fitters.find(f => f.name === 'v2 (shipped)')!;
  const base = d.fitters.find(f => f.name.startsWith('all-Mid'))!;
  const recent = d.oot.slice(-5).reverse();
  const bins = d.keeper.bins.filter(b => b.n >= 10);

  return (
    <div className="flex flex-col gap-6 pb-3 text-sm text-ink-2">
      <section>
        <p className="text-xl font-semibold text-ink t-num">{pct(ship.balanced)}</p>
        <p>
          of the time the grade matches your stars on shoots it was not fitted on (balanced over Mid and Strong,
          so the common class can't inflate it). Guessing "Mid" for everything scores {pct(base.balanced)}.
          Likely range {pct(ship.ci[0])}–{pct(ship.ci[1])}.
        </p>
        <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-5">
          <Stat label="Your Strong found" value={pct(ship.recall.Strong)}/>
          <Stat label="Your Mid found" value={pct(ship.recall.Mid)}/>
          <Stat label="Your Weak found" value={d.weak_measurable ? pct(ship.recall.Weak) : 'n/a'}/>
          <Stat label="Weighted kappa" value={ship.qwk.toFixed(2)} title="Quadratic weighted kappa: 1 = always agrees, 0 = chance. Near-misses (Mid vs Strong) cost less than Weak vs Strong."/>
          <Stat label="Rank agreement" value={d.spearman.toFixed(2)} title="Spearman correlation between the machine score and your stars."/>
        </div>
        <p className="mt-2 text-ink-3">
          {d.n} rated photos from {d.shoot_days} shoot-days: {d.counts.Strong} Strong, {d.counts.Mid} Mid,
          {' '}{d.counts.Weak} Weak. Lines now: Strong from {d.lines.strong.toFixed(2)}, Mid from {d.lines.mid.toFixed(2)}.
        </p>
      </section>

      {!d.weak_measurable && (
        <section className="rounded-sm border border-line bg-raised px-3 py-2">
          <p className="font-semibold text-ink">Weak can't be checked yet</p>
          <p>Only {d.counts.Weak} photo{d.counts.Weak === 1 ? ' is' : 's are'} rated 1★, so nothing tells the grader where
            your rejects start. Use Teach (50): about a fifth of its picks are likely rejects. Give real rejects 1★.</p>
        </section>
      )}

      {recent.length > 0 && (
        <section>
          <p className="t-label mb-1">Newest shoots, graded using only earlier shoots</p>
          <table className="w-full t-num">
            <tbody>
              {recent.map(o => (
                <tr key={o.shoot + o.date} className="border-b border-line">
                  <td className="py-1 pr-2 text-ink">{o.shoot}</td>
                  <td className="py-1 pr-2 text-ink-3">{o.date || ''}</td>
                  <td className="py-1 pr-2 text-ink-3">{o.n} photos</td>
                  <td className={`py-1 text-right ${o.balanced != null && o.balanced < 0.6 ? 'font-semibold text-ink' : ''}`}>
                    {pct(o.balanced)}{o.balanced != null && o.balanced < 0.6 ? ' · rate ~30 here' : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1 text-ink-3">This is what a brand-new shoot gets. Low rows are where your ratings help most.</p>
        </section>
      )}

      {bins.length > 0 && (
        <section>
          <p className="t-label mb-1">When it's confident a photo is a keeper, is it right?</p>
          <table className="w-full t-num">
            <thead><tr className="text-left text-ink-3"><th className="font-normal">Confidence</th><th className="font-normal">Photos</th><th className="font-normal">Actually your 4–5★</th></tr></thead>
            <tbody>
              {bins.map(b => (
                <tr key={b.lo} className="border-b border-line">
                  <td className="py-1">{pct(b.said)}</td><td className="py-1">{b.n}</td>
                  <td className="py-1">{pct(b.actual)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1 text-ink-3">Average gap {pct(d.keeper.ece)} (calibration error). Close columns mean honest confidence.</p>
        </section>
      )}

      <section>
        <p className="t-label mb-1">Your own consistency</p>
        {d.retest ? (
          <p>Re-rating {d.retest.n} photos blind, you gave the same star {pct(d.retest.exact_star)} of the time and the same
            grade {pct(d.retest.grade_agree)}. That's the ceiling: no grader can match you more closely than you match yourself.</p>
        ) : (
          <p>Not measured yet. <button className="cursor-pointer border-0 bg-transparent p-0 text-ink underline" onClick={onRerate}>Re-rate 50 photos blind</button>, about 10 minutes.</p>
        )}
      </section>

      <div className="flex items-center gap-3">
        <Button disabled={busy} onClick={() => load(true)}>{busy ? 'Measuring…' : 'Run full check'}</Button>
        <span className="text-ink-3">{d.quick ? 'Quick check' : 'Full check'} · {d.seconds}s</span>
      </div>
    </div>
  );
}

function Stat({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="rounded-sm border border-line bg-raised px-2 py-1" title={title}>
      <p className="text-md font-semibold text-ink t-num">{value}</p>
      <p className="text-xs text-ink-3">{label}</p>
    </div>
  );
}

function Rerate() {
  const [s, setS] = useState<Session | null>(null);
  const [i, setI] = useState(0);
  const [phase, setPhase] = useState<'guide' | 'rate' | 'done'>('guide');
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const d: Session = (await axios.get(`${API}/api/calibration/retest`)).data;
      setS(d);
      const next = d.paths.findIndex(p => !(p in d.answers));
      setI(next < 0 ? d.paths.length : next);
      setPhase(next < 0 && d.paths.length ? 'done' : d.done > 0 ? 'rate' : 'guide');
    } catch { setErr('Could not load the session. Is the server running?'); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const put = useCallback(async (stars: number) => {
    if (!s || i >= s.paths.length) return;
    const p = s.paths[i];
    try { await axios.post(`${API}/api/calibration/retest`, { path: p, stars }); }
    catch { setErr('Could not save that answer. Try again.'); return; }
    const answers = { ...s.answers, [p]: stars };
    setS({ ...s, answers, done: Object.keys(answers).length });
    if (i + 1 >= s.paths.length) { await load(); setPhase('done'); } else setI(i + 1);
  }, [s, i, load]);

  useEffect(() => {
    if (phase !== 'rate') return;
    const h = (e: KeyboardEvent) => {
      if (e.key >= '1' && e.key <= '5') { e.preventDefault(); e.stopPropagation(); void put(+e.key); }
      if (e.key === 'Backspace' && i > 0) { e.preventDefault(); setI(i - 1); }
    };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [phase, put, i]);

  if (err) return <p className="py-4 text-sm text-ink-2">{err}</p>;
  if (!s) return <p className="py-4 text-sm text-ink-3">Loading…</p>;
  if (!s.paths.length) return <p className="py-4 text-sm text-ink-2">No rated photos are on disk right now, so there is nothing to re-rate.</p>;

  if (phase === 'guide') return (
    <div className="flex flex-col gap-4 pb-3 text-sm text-ink-2">
      <p>Before re-rating, look at what each star level has meant so far. These are your own photos, two per level,
        the most typical of that level. Decide what each level means to you and keep it the same every session.</p>
      {[5, 4, 3, 2, 1].filter(k => s.anchors[k]).map(k => (
        <section key={k}>
          <p className="mb-1"><span className="font-semibold text-ink">{'★'.repeat(k)}</span>
            <span className="text-ink-3"> · {s.meaning[k]}</span></p>
          <div className="flex flex-wrap gap-2">
            {s.anchors[k].map(p => <img key={p} src={thumbUrl(p)} alt={name(p)} loading="lazy"
              style={{ height: 160 }} className="rounded-sm bg-well object-cover"/>)}
          </div>
        </section>
      ))}
      <div><Button variant="solid" onClick={() => setPhase('rate')}>Start blind re-rate ({s.paths.length} photos)</Button></div>
    </div>
  );

  if (phase === 'done') {
    const r = s.result;
    return (
      <div className="flex flex-col gap-3 pb-3 text-sm text-ink-2">
        <p className="text-md font-semibold text-ink">Session finished</p>
        {r ? (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat label="Same star as before" value={pct(r.exact_star)}/>
            <Stat label="Within one star" value={pct(r.within_one)}/>
            <Stat label="Same grade" value={pct(r.grade_agree)}/>
            <Stat label="Star kappa" value={r.star_qwk.toFixed(2)} title="Quadratic weighted kappa between your two ratings. Above 0.8 is very consistent."/>
          </div>
        ) : <p>Not enough answers to measure.</p>}
        <p>This is your ceiling: no grader can match you more closely than you match yourself. Your original ratings were not changed.</p>
        <div><Button onClick={async () => { await axios.post(`${API}/api/calibration/retest/new`); setS(null); await load(); }}>
          Start another session with different photos</Button></div>
      </div>
    );
  }

  const p = s.paths[i];
  return (
    <div className="flex flex-col items-center gap-2 pb-3 text-sm">
      <p className="text-ink-3 t-num">{i + 1} / {s.paths.length} · press 1–5, Backspace goes back · your earlier stars are hidden</p>
      <img key={p} src={`${photoUrl(p)}&max=1600`} alt={`Photo ${i + 1}`}
        className="max-h-[55vh] max-w-full rounded-sm bg-well object-contain"/>
      {i + 1 < s.paths.length && <link rel="prefetch" href={`${photoUrl(s.paths[i + 1])}&max=1600`}/>}
      <div className="flex gap-1">
        {[1, 2, 3, 4, 5].map(k => (
          <Button key={k} variant={s.answers[p] === k ? 'solid' : 'default'} onClick={() => void put(k)}>{k}★</Button>
        ))}
      </div>
    </div>
  );
}
