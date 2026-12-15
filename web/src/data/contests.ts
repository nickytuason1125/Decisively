// The contest directory. Deadlines and prizes change every edition and must
// come from the organiser's own site — leave them null rather than guess.
// A null deadline shows "Check the organiser's site" and no countdown.
import type { ContestBrief, ContestFormat } from '../../../billing/shared/src/index.ts';
import { COMPETITION_URL } from '../lib/config.ts';

export interface Contest {
  contest_id: string;
  name: string;
  organiser_url: string;
  /** Which winner-RAG rubric Decisively judges against (rubrics/<tag>.json in R2). */
  jury_profile_tag: string;
  jury_style: string;
  theme: string;
  formats: ContestFormat[];
  /** ISO date, end of entries. null until confirmed from the organiser. */
  deadline: string | null;
  prize_pool: string | null;
  min_px?: number;
  max_mb?: number;
  require_exif?: boolean;
  ours?: boolean;
}

export const JURY_PROFILES: Record<string, string> = {
  hipa_dramatic: 'Dramatic extremes',
  wpp_documentary: 'Documentary urgency',
  swpa_formal: 'Formal and conceptual',
  firstcut_open: 'Our own jury',
};

const CURATED: Contest[] = [
  {
    contest_id: 'hipa',
    name: 'Hamdan International Photography Award',
    organiser_url: 'https://www.hipa.ae',
    jury_profile_tag: 'hipa_dramatic',
    jury_style: 'Rewards peak light, scale and spectacle; technically flawless frames with a single overwhelming idea.',
    theme: 'See the organiser’s current theme',
    formats: ['single', 'portfolio'],
    deadline: null,
    prize_pool: null,
  },
  {
    contest_id: 'world-press-photo',
    name: 'World Press Photo Contest',
    organiser_url: 'https://www.worldpressphoto.org',
    jury_profile_tag: 'wpp_documentary',
    jury_style: 'Rewards news value and access: pictures that show what happened and why it matters, unstaged.',
    theme: 'Photojournalism and documentary',
    formats: ['single', 'portfolio'],
    deadline: null,
    prize_pool: null,
    require_exif: true,
  },
  {
    contest_id: 'sony-world-photography-awards',
    name: 'Sony World Photography Awards',
    organiser_url: 'https://www.worldphoto.org',
    jury_profile_tag: 'swpa_formal',
    jury_style: 'Rewards a coherent visual idea carried across a series; composition and concept over spectacle.',
    theme: 'Open and professional categories',
    formats: ['single', 'portfolio'],
    deadline: null,
    prize_pool: null,
  },
];

export function contests(): Contest[] {
  const own: Contest[] = COMPETITION_URL ? [{
    contest_id: 'firstcut-open',
    name: 'The Decisively Open',
    organiser_url: COMPETITION_URL,
    jury_profile_tag: 'firstcut_open',
    jury_style: 'Judged by our own jury; entries can go straight from Decisively once you approve them.',
    theme: 'See the current brief',
    formats: ['single', 'portfolio'],
    deadline: null,
    prize_pool: null,
    ours: true,
  }] : [];
  return [...own, ...CURATED];
}

/** The brief Decisively (or an agent) takes to /v1/contest/match-brief. */
export function briefFor(c: Contest, format: ContestFormat = c.formats[0]): ContestBrief {
  return {
    contest_id: c.contest_id,
    theme: c.theme,
    jury_profile_tag: c.jury_profile_tag,
    format,
    ...(c.min_px ? { min_px: c.min_px } : {}),
    ...(c.max_mb ? { max_mb: c.max_mb } : {}),
    ...(c.require_exif ? { require_exif: true } : {}),
    ...(c.ours && c.organiser_url.startsWith('https://') ? { callback_url: `${c.organiser_url.replace(/\/$/, '')}/api/entries` } : {}),
  };
}

export function matchDeepLink(c: Contest): string {
  const q = new URLSearchParams({ contest_id: c.contest_id, jury_profile: c.jury_profile_tag });
  return `firstcut://contest-match?${q}`;
}

/** Whole days until the deadline (end of that day, UTC); null without one. */
export function daysLeft(c: Contest, now = Date.now()): number | null {
  if (!c.deadline) return null;
  const end = Date.parse(`${c.deadline}T23:59:59Z`);
  if (Number.isNaN(end)) return null;
  const days = (end - now) / 86_400_000;
  // Past the deadline is negative from its first second, never "0 days left".
  return days < 0 ? Math.floor(days) : Math.ceil(days);
}
