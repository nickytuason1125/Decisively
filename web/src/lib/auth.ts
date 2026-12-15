// Supabase Auth in the browser. The client is created on first use so the
// build-time prerender never touches it.
import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';
import { useEffect, useState } from 'react';
import { SUPABASE_ANON_KEY, SUPABASE_URL } from './config.ts';

let client: SupabaseClient | null = null;

export const authConfigured = () => Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

export function supabase(): SupabaseClient {
  if (!authConfigured()) throw new Error('Sign-in is not configured (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY)');
  client ??= createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce' },
  });
  return client;
}

export type AuthState = { status: 'loading' } | { status: 'signed-out' } | { status: 'signed-in'; session: Session }
  | { status: 'unconfigured' };

export function useSession(): AuthState {
  const [state, setState] = useState<AuthState>({ status: 'loading' });
  useEffect(() => {
    if (!authConfigured()) { setState({ status: 'unconfigured' }); return; }
    const sb = supabase();
    sb.auth.getSession().then(({ data }) =>
      setState(data.session ? { status: 'signed-in', session: data.session } : { status: 'signed-out' }));
    const { data } = sb.auth.onAuthStateChange((_e, session) =>
      setState(session ? { status: 'signed-in', session } : { status: 'signed-out' }));
    return () => data.subscription.unsubscribe();
  }, []);
  return state;
}
