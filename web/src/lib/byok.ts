// Power users' own model keys. They live only in this browser — session
// storage unless the user ticks "remember on this device" — and leave it
// only as the X-BYOK-Key header of a run the user starts.

export type ByokProvider = 'gemini' | 'anthropic' | 'openrouter';

export interface ByokSettings {
  provider: ByokProvider;
  key: string;
  autoFallback: boolean;
  remember: boolean;
}

const STORE_KEY = 'firstcut.byok';

export const PROVIDERS: Record<ByokProvider, { label: string; prefix: string; model: string; via?: 'openrouter' }> = {
  gemini: { label: 'Google Gemini', prefix: 'AIza', model: 'gemini-2.5-flash' },
  anthropic: { label: 'Anthropic', prefix: 'sk-ant-', model: 'claude-haiku-4-5' },
  openrouter: { label: 'OpenRouter', prefix: 'sk-or-', model: 'gemini-2.5-flash', via: 'openrouter' },
};

/** A wrong-provider key is the commonest mistake; catch it before a run. */
export function keyProblem(provider: ByokProvider, key: string): string | null {
  const k = key.trim();
  if (!k) return 'Paste a key first';
  if (/\s/.test(k)) return 'Keys don’t contain spaces; check the paste';
  const p = PROVIDERS[provider];
  if (!k.startsWith(p.prefix)) return `${p.label} keys start with “${p.prefix}”`;
  return null;
}

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function loadByok(session: Storage, local: Storage): ByokSettings | null {
  const raw = session.getItem(STORE_KEY) ?? local.getItem(STORE_KEY);
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as ByokSettings;
    return s.provider in PROVIDERS && typeof s.key === 'string' ? s : null;
  } catch {
    return null;
  }
}

export function saveByok(session: Storage, local: Storage, s: ByokSettings): void {
  clearByok(session, local);
  (s.remember ? local : session).setItem(STORE_KEY, JSON.stringify({ ...s, key: s.key.trim() }));
}

export function clearByok(session: Storage, local: Storage): void {
  session.removeItem(STORE_KEY);
  local.removeItem(STORE_KEY);
}

export function maskKey(key: string): string {
  return key.length <= 8 ? '••••' : `${key.slice(0, 4)}…${key.slice(-4)}`;
}
