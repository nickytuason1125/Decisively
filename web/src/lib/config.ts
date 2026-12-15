// Every deploy-specific value in one place. Set them as VITE_* variables in
// the Cloudflare Pages project (or web/.env.local for development).
const env = (import.meta as { env?: Record<string, string | undefined> }).env ?? {};

export const BRAND = 'Decisively';
export const API_URL = env.VITE_API_URL ?? 'https://api.decisively.studio';
export const SUPABASE_URL = env.VITE_SUPABASE_URL ?? '';
export const SUPABASE_ANON_KEY = env.VITE_SUPABASE_ANON_KEY ?? '';
export const DOWNLOAD_MAC_URL = env.VITE_DOWNLOAD_MAC_URL ?? '/download/mac';
export const DOWNLOAD_WINDOWS_URL = env.VITE_DOWNLOAD_WINDOWS_URL ?? '/download/windows';
/** Our own competition site; its card is hidden until this is set. */
export const COMPETITION_URL = env.VITE_COMPETITION_URL ?? '';

/**
 * Aftershoot's monthly price used in the comparison, in cents.
 * UNVERIFIED: taken from the build spec. Confirm it against aftershoot.com
 * before launch — it is a public claim about another company's pricing.
 */
export const AFTERSHOOT_MONTHLY_CENTS = 5500;
