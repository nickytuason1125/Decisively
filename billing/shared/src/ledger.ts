// Mirrors billing/supabase/migrations/0001_wallet_ledger.sql. All money is
// integer cents; ledger credits are positive, debits negative.

export const LEDGER_ENTRY_TYPES = [
  'starter_grant',
  'topup',
  'migration_bounty',
  'run_orchestration',
  'run_managed_inference',
  'contest_jury_audit',
  'run_refund',
] as const;
export type LedgerEntryType = (typeof LEDGER_ENTRY_TYPES)[number];

/** Entry types that take money out of a wallet (negative amount_cents). */
export const DEBIT_ENTRY_TYPES = [
  'run_orchestration',
  'run_managed_inference',
  'contest_jury_audit',
] as const satisfies readonly LedgerEntryType[];
export type DebitEntryType = (typeof DEBIT_ENTRY_TYPES)[number];

export interface Profile {
  user_id: string;
  email: string | null;
  stripe_customer_id: string | null;
  starter_grant_claimed: boolean;
  migration_bounty_claimed: boolean;
  hardware_fingerprint: string | null;
  created_at: string;
}

export interface Wallet {
  user_id: string;
  balance_cents: number;
  updated_at: string;
}

export interface LedgerEntry {
  id: string;
  user_id: string;
  amount_cents: number;
  entry_type: LedgerEntryType;
  reference_id: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

/** What a signed-in client can read; the hash is never exposed to it. */
export interface ApiTokenSummary {
  id: string;
  user_id: string;
  label: string | null;
  last_used_at: string | null;
  created_at: string;
}

/** Personal access tokens: `fc_live_` + 43 url-safe base64 chars (32 random bytes). */
export const API_TOKEN_PREFIX = 'fc_live_';
export const API_TOKEN_PATTERN = /^fc_live_[A-Za-z0-9_-]{43}$/;

// ── RPC results ──────────────────────────────────────────────────────────────
export interface AuthorizeRunResult {
  ledger_id: string;
  balance_cents: number;
  /** true when this run id was already charged — a retry, not a second charge. */
  already_authorized: boolean;
}
export interface RefundResult { refunded_cents: number; balance_cents: number | null }
export interface TopupResult { balance_cents: number; already_credited: boolean }
export interface StarterBonusResult { granted: boolean; balance_cents: number }

// ── Errors ───────────────────────────────────────────────────────────────────
/** Semantic codes shared by the Worker API, the CLI (exit/JSON) and the MCP server. */
export type SemanticErrorCode =
  | '402_INSUFFICIENT_WALLET'
  | '403_DEVICE_ALREADY_CLAIMED'
  | '404_WALLET_NOT_FOUND'
  | '409_ALREADY_CLAIMED'
  | '409_RUN_ID_CONFLICT'
  | '422_CONTEST_RULE_VIOLATION'
  | '422_INVALID_REQUEST'
  | '429_BYOK_RATE_LIMITED'
  | '206_CPU_FALLBACK_ACTIVE';

/** SQLSTATE raised by the ledger RPCs → semantic code + HTTP status. */
export const RPC_ERRORS: Record<string, { code: SemanticErrorCode; http: number }> = {
  P0402: { code: '402_INSUFFICIENT_WALLET', http: 402 },
  P0403: { code: '403_DEVICE_ALREADY_CLAIMED', http: 403 },
  P0404: { code: '404_WALLET_NOT_FOUND', http: 404 },
  P0409: { code: '409_RUN_ID_CONFLICT', http: 409 },
  '22023': { code: '422_INVALID_REQUEST', http: 422 },
};

/** Map a Postgres error (code + message) from an RPC to the shared code. */
export function mapRpcError(err: { code?: string; message?: string }):
  { code: SemanticErrorCode; http: number } | null {
  if (err.code === 'P0409' && err.message === 'ALREADY_CLAIMED') {
    return { code: '409_ALREADY_CLAIMED', http: 409 };
  }
  return (err.code && RPC_ERRORS[err.code]) || null;
}
