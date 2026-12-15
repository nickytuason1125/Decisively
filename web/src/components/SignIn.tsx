import { useState } from 'react';
import { supabase } from '../lib/auth.ts';
import { Notice } from './Chrome.tsx';

/** Google, Apple, or email and password (for VMs and headless machines). */
export function SignIn({ returnTo }: { returnTo: string }) {
  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);

  const oauth = async (provider: 'google' | 'apple') => {
    setMsg(null);
    const { error } = await supabase().auth.signInWithOAuth({ provider, options: { redirectTo: location.origin + returnTo } });
    if (error) setMsg({ kind: 'error', text: error.message });
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const sb = supabase().auth;
    const { error } = mode === 'in'
      ? await sb.signInWithPassword({ email, password })
      : await sb.signUp({ email, password, options: { emailRedirectTo: location.origin + returnTo } });
    setBusy(false);
    if (error) setMsg({ kind: 'error', text: error.message });
    else if (mode === 'up') setMsg({ kind: 'ok', text: `We sent a confirmation link to ${email}. Open it, then sign in here.` });
  };

  return (
    <div className="auth">
      <button type="button" className="btn" onClick={() => oauth('google')}>Continue with Google</button>
      <button type="button" className="btn" onClick={() => oauth('apple')}>Continue with Apple</button>
      <div className="divider">or with email</div>
      <form className="auth" onSubmit={submit}>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="password">Password</label>
          <input id="password" type="password" required minLength={8}
            autoComplete={mode === 'in' ? 'current-password' : 'new-password'} value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <button className="btn btn-primary" disabled={busy}>{mode === 'in' ? 'Sign in' : 'Create account'}</button>
      </form>
      <p className="small">
        {mode === 'in' ? 'New to Decisively? ' : 'Already have an account? '}
        <button type="button" className="link-btn" onClick={() => { setMode(mode === 'in' ? 'up' : 'in'); setMsg(null); }}>
          {mode === 'in' ? 'Create an account' : 'Sign in'}
        </button>
      </p>
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
    </div>
  );
}
