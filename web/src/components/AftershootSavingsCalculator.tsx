import { useEffect, useState } from 'react';
import { DEFAULT_RATE_CARD, type RateCard } from '../../../billing/shared/src/index.ts';
import { fetchRateCard } from '../lib/api.ts';
import { AFTERSHOOT_MONTHLY_CENTS } from '../lib/config.ts';
import { DEFAULT_SEASON, formatUsd, MONTHS, yearOfShoots } from '../lib/savings.ts';

export function AftershootSavingsCalculator() {
  const [card, setCard] = useState<RateCard>(DEFAULT_RATE_CARD);
  const [shoots, setShoots] = useState(4);
  const [raws, setRaws] = useState(2500);
  const [byok, setByok] = useState(false);
  const [season, setSeason] = useState<boolean[]>(DEFAULT_SEASON);

  useEffect(() => { fetchRateCard().then(setCard); }, []);

  const r = yearOfShoots(card, {
    shootsPerMonth: shoots, rawsPerShoot: raws, activeMonths: season, byok,
    competitorMonthlyCents: AFTERSHOOT_MONTHLY_CENTS,
  });
  const peak = Math.max(AFTERSHOOT_MONTHLY_CENTS, ...r.monthlyCents, 1);
  const toggleMonth = (i: number) => setSeason((s) => s.map((on, k) => (k === i ? !on : on)));

  return (
    <div className="calc">
      <div className="stack" style={{ ['--gap' as string]: '1.5rem' }}>
        <div className="field">
          <div className="field-row">
            <label htmlFor="shoots">Shoots a month</label>
            <output htmlFor="shoots">{shoots}</output>
          </div>
          <input id="shoots" type="range" min={0} max={15} step={1} value={shoots}
            onChange={(e) => setShoots(Number(e.target.value))} />
        </div>
        <div className="field">
          <div className="field-row">
            <label htmlFor="raws">RAW files per shoot</label>
            <output htmlFor="raws" className="num">{raws.toLocaleString('en-US')}</output>
          </div>
          <input id="raws" type="range" min={500} max={6000} step={100} value={raws}
            onChange={(e) => setRaws(Number(e.target.value))} />
        </div>
        <label className="toggle">
          <input type="checkbox" checked={byok} onChange={(e) => setByok(e.target.checked)} />
          I’ll use my own AI key
        </label>
        <p className="quiet small">
          {shoots === 0 || raws === 0 ? 'No shoots, no charge.' : (
            <>One shoot costs <span className="num">{formatUsd(r.perShootCents)}</span>
              {byok ? ' with your own key (you pay the AI provider separately).' : ', AI included.'}</>
          )}
        </p>
      </div>

      <div>
        <p id="months-help" className="quiet small">Tap a month you don’t shoot. Decisively costs nothing that month; the subscription still bills.</p>
        <div className="months" role="group" aria-labelledby="months-help">
          {MONTHS.map((m, i) => {
            const us = r.monthlyCents[i];
            return (
              <button key={m} type="button" className="month" aria-pressed={season[i]} onClick={() => toggleMonth(i)}
                aria-label={`${m}: ${season[i] ? `shooting, Decisively ${formatUsd(us)}` : 'off season, Decisively $0'}, Aftershoot ${formatUsd(AFTERSHOOT_MONTHLY_CENTS)}`}>
                <span className="bars" aria-hidden="true">
                  <span className="bar bar-them" style={{ height: `${(AFTERSHOOT_MONTHLY_CENTS / peak) * 100}%` }} />
                  <span className="bar bar-us" style={{ height: `${(us / peak) * 100}%` }} />
                </span>
                <span className="m" aria-hidden="true">{m}</span>
              </button>
            );
          })}
        </div>
        <div className="legend" aria-hidden="true">
          <span><i style={{ background: 'var(--frame-1)' }} />Aftershoot</span>
          <span><i style={{ background: 'var(--ink)' }} />Decisively</span>
        </div>

        <div className="totals">
          <div className="total">
            <div className="quiet small">Aftershoot, a year</div>
            <div className="amount">{formatUsd(r.competitorYearCents, { whole: true })}</div>
            <div className="quiet small num">{formatUsd(AFTERSHOOT_MONTHLY_CENTS)} every month, shooting or not</div>
          </div>
          <div className="total us">
            <div className="quiet small">Decisively, a year</div>
            <div className="amount">{formatUsd(r.firstcutYearCents)}</div>
            <div className="quiet small">{r.offMonths ? `$0 in your ${r.offMonths} off-season ${r.offMonths === 1 ? 'month' : 'months'}` : 'Billed per shoot'}</div>
          </div>
        </div>
        <p className="verdict" aria-live="polite">
          {r.savedYearCents > 0
            ? <>At this pace you keep <strong className="num">{formatUsd(r.savedYearCents)}</strong> a year.</>
            : <>At this volume a subscription costs less. Decisively is built for photographers whose work comes and goes.</>}
        </p>
        <p className="quiet small" style={{ marginTop: '0.75rem' }}>
          Aftershoot plans vary; this compares against {formatUsd(AFTERSHOOT_MONTHLY_CENTS)} a month. Decisively prices are read live from our rate card, so they match what you’re charged.
        </p>
      </div>
    </div>
  );
}
