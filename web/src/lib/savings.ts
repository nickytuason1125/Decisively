// The calculator's arithmetic. Prices come from the rate card (the same one
// the Worker charges from), never from copy on the page.
import { quoteRun, type RateCard, type Slot } from '../../../billing/shared/src/index.ts';

export interface SavingsInput {
  shootsPerMonth: number;
  rawsPerShoot: number;
  /** 12 entries, January first: true when the photographer works that month. */
  activeMonths: boolean[];
  byok: boolean;
  slot?: Slot;
  competitorMonthlyCents: number;
}

export interface SavingsResult {
  perShootCents: number;
  monthlyCents: number[];
  firstcutYearCents: number;
  competitorYearCents: number;
  savedYearCents: number;
  offMonths: number;
}

export function perShootCents(card: RateCard, raws: number, byok: boolean, slot: Slot = 'workhorse'): number {
  if (raws <= 0) return 0;
  return quoteRun(card, { slot, path: byok ? 'byok' : 'managed', imageCount: Math.round(raws) }).costCents;
}

export function yearOfShoots(card: RateCard, i: SavingsInput): SavingsResult {
  const shoot = perShootCents(card, i.rawsPerShoot, i.byok, i.slot);
  const perMonth = shoot * Math.max(0, Math.round(i.shootsPerMonth));
  const monthlyCents = i.activeMonths.map((on) => (on ? perMonth : 0));
  const firstcutYearCents = monthlyCents.reduce((a, b) => a + b, 0);
  const competitorYearCents = i.competitorMonthlyCents * 12;
  return {
    perShootCents: shoot,
    monthlyCents,
    firstcutYearCents,
    competitorYearCents,
    savedYearCents: competitorYearCents - firstcutYearCents,
    offMonths: i.activeMonths.filter((on) => !on).length,
  };
}

export function formatUsd(cents: number, opts: { whole?: boolean } = {}): string {
  const sign = cents < 0 ? '−' : '';
  const v = Math.abs(cents) / 100;
  const whole = opts.whole ?? Number.isInteger(v);
  return `${sign}$${v.toLocaleString('en-US', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 })}`;
}

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Default season: quiet in Jan, Feb and Dec. */
export const DEFAULT_SEASON = MONTHS.map((_, i) => i !== 0 && i !== 1 && i !== 11);
