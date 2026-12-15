// Prices and cost maths. DEFAULT_RATE_CARD is the fallback; the Worker reads
// the live card from KV so prices change without a release.
import type { DebitEntryType } from './ledger.ts';

export type Slot = 'workhorse' | 'flagship';
export type BillingPath = 'managed' | 'byok';
export type ContestFormat = 'single' | 'portfolio';

export interface SlotRates {
  /** Charged on BYOK runs: RAW decode, tiling, embeddings, sequencing, XMP. */
  byokOrchestrationPer1000Cents: number;
  /** Charged on managed runs: orchestration + our hosted model. */
  managedAllInPer1000Cents: number;
  /** BYOK keys may only call these model ids. */
  allowedModels: readonly string[];
}

export interface RateCard {
  version: string;
  slots: Record<Slot, SlotRates>;
  contest: {
    singleFlatCents: number;
    singleMaxFrames: number;
    portfolioFlatCents: number;
    portfolioMinFrames: number;
    portfolioMaxFrames: number;
  };
  minimumRunCents: number;
  starterGrantCents: number;
  starterBonusCents: number;
  topupPacksCents: readonly number[];
  /** Platform fee on top-ups, in basis points (600 = 6%). */
  topupFeeBps: number;
}

export const DEFAULT_RATE_CARD: RateCard = {
  version: '2026-12-15',
  slots: {
    workhorse: {
      byokOrchestrationPer1000Cents: 35,
      managedAllInPer1000Cents: 75,
      allowedModels: ['gemini-2.5-flash', 'claude-haiku-4-5'],
    },
    flagship: {
      byokOrchestrationPer1000Cents: 75,
      managedAllInPer1000Cents: 180,
      allowedModels: ['claude-sonnet-4-5', 'gemini-2.5-pro'],
    },
  },
  contest: {
    singleFlatCents: 50,
    singleMaxFrames: 50,
    portfolioFlatCents: 150,
    portfolioMinFrames: 5,
    portfolioMaxFrames: 15,
  },
  minimumRunCents: 10,
  starterGrantCents: 200,
  starterBonusCents: 800,
  topupPacksCents: [1500, 3500, 7500],
  topupFeeBps: 600,
};

export class QuoteError extends Error {
  constructor(message: string) { super(message); this.name = 'QuoteError'; }
}

export interface RunQuote {
  costCents: number;
  entryType: DebitEntryType;
  perThousandCents: number;
  imageCount: number;
}

/** Cost of a cull/narrative run. Rounds up to the cent, never below the minimum. */
export function quoteRun(card: RateCard, opts: { slot: Slot; path: BillingPath; imageCount: number }): RunQuote {
  const { slot, path, imageCount } = opts;
  if (!Number.isInteger(imageCount) || imageCount <= 0) {
    throw new QuoteError('imageCount must be a positive integer');
  }
  const rates = card.slots[slot];
  if (!rates) throw new QuoteError(`unknown slot: ${slot}`);
  const perThousandCents = path === 'byok'
    ? rates.byokOrchestrationPer1000Cents
    : rates.managedAllInPer1000Cents;
  const costCents = Math.max(card.minimumRunCents, Math.ceil((imageCount * perThousandCents) / 1000));
  return {
    costCents,
    entryType: path === 'byok' ? 'run_orchestration' : 'run_managed_inference',
    perThousandCents,
    imageCount,
  };
}

/** Flat Competition Mode jury fee; throws when the frame count breaks the format's rules. */
export function quoteContest(card: RateCard, format: ContestFormat, frameCount: number): number {
  const c = card.contest;
  if (!Number.isInteger(frameCount) || frameCount <= 0) {
    throw new QuoteError('frameCount must be a positive integer');
  }
  if (format === 'single') {
    if (frameCount > c.singleMaxFrames) {
      throw new QuoteError(`single-image jury takes at most ${c.singleMaxFrames} frames`);
    }
    return c.singleFlatCents;
  }
  if (frameCount < c.portfolioMinFrames || frameCount > c.portfolioMaxFrames) {
    throw new QuoteError(`portfolio takes ${c.portfolioMinFrames}–${c.portfolioMaxFrames} frames`);
  }
  return c.portfolioFlatCents;
}

/** True when a BYOK request names a model on the slot's allowlist. */
export function isAllowedModel(card: RateCard, slot: Slot, model: string): boolean {
  return card.slots[slot]?.allowedModels.includes(model) ?? false;
}

export interface TopupQuote { creditCents: number; feeCents: number; chargeCents: number }

/** A pack credits its face value; the platform fee is added on top at checkout. */
export function quoteTopup(card: RateCard, packCents: number): TopupQuote {
  if (!card.topupPacksCents.includes(packCents)) {
    throw new QuoteError(`not an offered pack: ${packCents}`);
  }
  const feeCents = Math.round((packCents * card.topupFeeBps) / 10_000);
  return { creditCents: packCents, feeCents, chargeCents: packCents + feeCents };
}
