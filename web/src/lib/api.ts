// Calls to the Decisively Worker. Errors arrive as { error: { code, message } }
// and become ApiFailure so pages can show the Worker's own explanation.
import { DEFAULT_RATE_CARD, type RateCard } from '../../../billing/shared/src/index.ts';
import { API_URL } from './config.ts';

export class ApiFailure extends Error {
  readonly code: string;
  readonly status: number;
  readonly extra: Record<string, unknown>;
  constructor(code: string, status: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.extra = extra;
  }
}

export async function api<T>(path: string, init: RequestInit & { token?: string; byokKey?: string } = {}): Promise<T> {
  const res = await apiRaw(path, init);
  return res.json() as Promise<T>;
}

/** Like api() but hands back the Response (for SSE streams). */
export async function apiRaw(path: string, init: RequestInit & { token?: string; byokKey?: string } = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.token) headers.set('Authorization', `Bearer ${init.token}`);
  if (init.byokKey) headers.set('X-BYOK-Key', init.byokKey);
  if (typeof init.body === 'string') headers.set('Content-Type', 'application/json');
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { ...init, headers });
  } catch {
    throw new ApiFailure('NETWORK', 0, 'Can’t reach Decisively. Check your connection and try again.');
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null) as { error?: { code?: string; message?: string } & Record<string, unknown> } | null;
    const { code = `HTTP_${res.status}`, message = `Request failed (${res.status})`, ...extra } = body?.error ?? {};
    throw new ApiFailure(code, res.status, message, extra);
  }
  return res;
}

/** Live prices; falls back to the card this site was built with. */
export async function fetchRateCard(): Promise<RateCard> {
  try {
    return await api<RateCard>('/v1/rate-card');
  } catch {
    return DEFAULT_RATE_CARD;
  }
}
