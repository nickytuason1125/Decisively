// Contest brief: what the competition website or an external agent sends to
// POST /v1/contest/match-brief and to `firstcut contest-pack --brief`.
import type { ContestFormat } from './rateCard.ts';

export interface ContestBrief {
  contest_id: string;
  theme: string;
  /** Which past-winner profile to judge against, e.g. 'hipa', 'world_press', 'sony_wpa'. */
  jury_profile_tag: string;
  format: ContestFormat;
  /** Minimum long edge in pixels. */
  min_px?: number;
  /** Maximum file size in megabytes. */
  max_mb?: number;
  require_exif?: boolean;
  /** Where the submission bundle is POSTed after human approval. https only. */
  callback_url?: string;
}

/** What the desktop packager writes as submission.json. */
export interface SubmissionManifest {
  contest_id: string;
  selected_files: string[];
  title: string;
  curator_caption: string;
  compliance_passed: true;
  approved_by_human: true;
  approved_at: string;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; errors: string[] };

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Validate untrusted JSON into a ContestBrief. Unknown fields are dropped. */
export function parseContestBrief(input: unknown): ParseResult<ContestBrief> {
  const errors: string[] = [];
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, errors: ['brief must be a JSON object'] };
  }
  const o = input as Record<string, unknown>;
  const str = (k: string, max: number): string | undefined => {
    const v = o[k];
    if (typeof v !== 'string' || v.trim() === '') { errors.push(`${k} is required`); return undefined; }
    if (v.length > max) { errors.push(`${k} is longer than ${max} characters`); return undefined; }
    return v.trim();
  };
  const posNum = (k: string, max: number): number | undefined => {
    const v = o[k];
    if (v === undefined) return undefined;
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v > max) {
      errors.push(`${k} must be a number between 0 and ${max}`);
      return undefined;
    }
    return v;
  };

  const contest_id = str('contest_id', 64);
  if (contest_id && !ID.test(contest_id)) errors.push('contest_id may use letters, digits, . _ - only');
  const theme = str('theme', 500);
  const jury_profile_tag = str('jury_profile_tag', 64);
  if (jury_profile_tag && !ID.test(jury_profile_tag)) errors.push('jury_profile_tag may use letters, digits, . _ - only');

  const format = o.format;
  if (format !== 'single' && format !== 'portfolio') errors.push("format must be 'single' or 'portfolio'");

  const min_px = posNum('min_px', 100_000);
  if (min_px !== undefined && !Number.isInteger(min_px)) errors.push('min_px must be a whole number');
  const max_mb = posNum('max_mb', 1_000);

  let require_exif: boolean | undefined;
  if (o.require_exif !== undefined) {
    if (typeof o.require_exif !== 'boolean') errors.push('require_exif must be true or false');
    else require_exif = o.require_exif;
  }

  let callback_url: string | undefined;
  if (o.callback_url !== undefined) {
    try {
      const u = new URL(String(o.callback_url));
      if (u.protocol !== 'https:') errors.push('callback_url must use https');
      else if (u.username || u.password) errors.push('callback_url must not carry credentials');
      else callback_url = u.toString();
    } catch {
      errors.push('callback_url is not a valid URL');
    }
  }

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      contest_id: contest_id!, theme: theme!, jury_profile_tag: jury_profile_tag!,
      format: format as ContestFormat,
      ...(min_px !== undefined && { min_px }),
      ...(max_mb !== undefined && { max_mb }),
      ...(require_exif !== undefined && { require_exif }),
      ...(callback_url !== undefined && { callback_url }),
    },
  };
}
