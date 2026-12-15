import { useEffect, useMemo, useState } from 'react';
import { Page } from '../components/Chrome.tsx';
import { briefFor, contests, daysLeft, JURY_PROFILES, matchDeepLink, type Contest } from '../data/contests.ts';

function deadlineText(c: Contest, now: number | null): string {
  if (!c.deadline) return 'Check the organiser’s site';
  const date = new Date(`${c.deadline}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  if (now === null) return date;                       // prerendered: no clock yet
  const d = daysLeft(c, now)!;
  if (d < 0) return `Closed ${date}`;
  if (d === 0) return `Closes today, ${date}`;
  return `${d} ${d === 1 ? 'day' : 'days'} left, closes ${date}`;
}

function downloadBrief(c: Contest) {
  const blob = new Blob([JSON.stringify(briefFor(c), null, 2)], { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${c.contest_id}.brief.json` });
  a.click();
  URL.revokeObjectURL(a.href);
}

export function Contests() {
  const all = contests();
  const [query, setQuery] = useState('');
  const [jury, setJury] = useState('');
  const [openOnly, setOpenOnly] = useState(false);
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const shown = useMemo(() => all.filter((c) => {
    if (jury && c.jury_profile_tag !== jury) return false;
    if (openOnly && now !== null && (daysLeft(c, now) ?? 1) < 0) return false;
    const q = query.trim().toLowerCase();
    return !q || `${c.name} ${c.theme} ${c.jury_style}`.toLowerCase().includes(q);
  }).sort((a, b) => (a.ours ? -1 : b.ours ? 1 : (a.deadline ?? '9999').localeCompare(b.deadline ?? '9999'))),
  [all, jury, openOnly, query, now]);

  return (
    <Page id="contests">
      <section className="hero" style={{ gridTemplateColumns: '1fr', paddingBottom: '2rem' }}>
        <div className="stack" style={{ ['--gap' as string]: '1.25rem' }}>
          <h1 style={{ maxWidth: '13ch' }}>Contests worth entering this year</h1>
          <p className="lead">
            Each jury rewards something different. Decisively learns what past winners had in common, then searches your
            archive for frames that fit both the jury and the way you shoot. Nothing is entered until you approve it.
          </p>
        </div>
      </section>

      <div className="filters" role="search">
        <div className="field">
          <label htmlFor="q">Search</label>
          <input id="q" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name or theme" />
        </div>
        <div className="field">
          <label htmlFor="jury">Jury style</label>
          <select id="jury" value={jury} onChange={(e) => setJury(e.target.value)}>
            <option value="">All styles</option>
            {Object.entries(JURY_PROFILES).filter(([tag]) => all.some((c) => c.jury_profile_tag === tag))
              .map(([tag, label]) => <option key={tag} value={tag}>{label}</option>)}
          </select>
        </div>
        <label className="toggle" style={{ minHeight: 44 }}>
          <input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} />
          Hide closed contests
        </label>
      </div>

      <p className="quiet small" style={{ marginTop: '1rem' }} aria-live="polite">
        {shown.length === all.length ? `${all.length} contests` : `${shown.length} of ${all.length} contests`}
      </p>

      {shown.length === 0 ? (
        <p style={{ marginTop: '2rem' }}>
          Nothing matches. <button type="button" className="link-btn" onClick={() => { setQuery(''); setJury(''); setOpenOnly(false); }}>Clear the filters</button>
        </p>
      ) : (
        <ul className="contest-list">
          {shown.map((c) => (
            <li key={c.contest_id} className="contest">
              <div className="stack" style={{ ['--gap' as string]: '0.6rem' }}>
                <h3><a href={c.organiser_url} rel="noopener">{c.name}</a></h3>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  {c.ours && <span className="tag tag-ours">Run by Decisively</span>}
                  <span className="tag">{JURY_PROFILES[c.jury_profile_tag]}</span>
                </div>
                <p>{c.jury_style}</p>
                <dl className="facts">
                  <dt>Deadline</dt><dd>{deadlineText(c, now)}</dd>
                  <dt>Prizes</dt><dd>{c.prize_pool ?? 'Check the organiser’s site'}</dd>
                  <dt>Entries</dt><dd>{c.formats.map((f) => (f === 'single' ? 'single images' : 'portfolios')).join(' and ')}</dd>
                </dl>
              </div>
              <div className="actions">
                <a className="btn btn-primary" href={matchDeepLink(c)}>Match my archive in Decisively</a>
                <button type="button" className="btn" onClick={() => downloadBrief(c)}>Download brief for agents</button>
                <span className="quiet small">Opens the desktop app. The brief is the JSON an agent passes to <code>firstcut contest-pack</code>.</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}
