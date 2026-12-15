import { useEffect, useState } from 'react';
import { Notice, Page } from '../components/Chrome.tsx';
import { SignIn } from '../components/SignIn.tsx';
import { api, ApiFailure } from '../lib/api.ts';
import { useSession } from '../lib/auth.ts';

type Bounty = { status: 'none' | 'pending_review' | 'approved' | 'rejected'; submitted_at?: string };

function BountyUploader({ token }: { token: string }) {
  const [bounty, setBounty] = useState<Bounty | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { api<Bounty>('/v1/bounty', { token }).then(setBounty).catch(() => setBounty({ status: 'none' })); }, [token]);
  useEffect(() => {
    if (!file) { setPreview(null); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  if (!bounty) return <p className="quiet">Checking your account…</p>;
  if (bounty.status === 'pending_review') {
    return <Notice>We have your screenshot from {new Date(bounty.submitted_at!).toLocaleDateString()}. Once someone has checked it, $8 appears in your wallet.</Notice>;
  }
  if (bounty.status === 'approved') return <Notice kind="ok">Approved. The $8 is in your wallet.</Notice>;
  if (bounty.status === 'rejected') return <Notice kind="error">We couldn’t verify that screenshot. Reply to the email we sent and we’ll take another look.</Notice>;

  const send = async () => {
    if (!file) return;
    setBusy(true);
    setError(null);
    const form = new FormData();
    form.append('screenshot', file);
    try {
      setBounty(await api<Bounty>('/v1/bounty', { method: 'POST', body: form, token }));
    } catch (e) {
      setError(e instanceof ApiFailure ? e.message : 'Upload failed. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack" style={{ maxWidth: '32rem' }}>
      <label className="drop">
        <span><strong>Choose your cancellation screenshot</strong></span>
        <span className="quiet small">PNG, JPEG or WebP, up to 5 MB. Show the confirmation page or email with the date.</span>
        <input className="sr-only" type="file" accept="image/png,image/jpeg,image/webp"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </label>
      {preview && <img src={preview} alt="The screenshot you chose" style={{ maxHeight: '16rem', border: '1px solid var(--rule)' }} />}
      <button type="button" className="btn btn-primary" disabled={!file || busy} onClick={send}>
        {busy ? 'Sending…' : 'Send screenshot'}
      </button>
      {error && <Notice kind="error">{error}</Notice>}
    </div>
  );
}

export function Switch() {
  const auth = useSession();
  return (
    <Page id="switch">
      <section className="hero" style={{ gridTemplateColumns: '1fr' }}>
        <div className="stack" style={{ ['--gap' as string]: '1.25rem' }}>
          <h1 style={{ maxWidth: '14ch' }}>Leaving Aftershoot? Bring your next shoot.</h1>
          <p className="lead">
            You don’t have to trust us first. Run one shoot through both, compare the picks, and cancel only if Decisively
            keeps up. When you do, send the cancellation screenshot and we add $8 to your wallet.
          </p>
        </div>
      </section>

      <section className="band" aria-labelledby="steps-h">
        <h2 id="steps-h">Switching takes three steps</h2>
        <ol className="steps">
          <li>
            <h3>Install Decisively and sign in</h3>
            <p>You get $2 of credit the first time you sign in on the desktop app, enough to cull a few shoots.</p>
          </li>
          <li>
            <h3>Run your next shoot through both</h3>
            <p>Point Decisively at the same folder. Compare its keepers with Aftershoot’s and look at what each one missed.</p>
          </li>
          <li>
            <h3>Cancel, then send the screenshot</h3>
            <p>
              Upload a screenshot of the cancellation below. Once we’ve checked it, $8 lands in your wallet. It’s a one-time
              bonus: if you’ve already topped up, you received it then.
            </p>
          </li>
        </ol>
      </section>

      <section className="band" aria-labelledby="bounty-h">
        <h2 id="bounty-h">Send your cancellation screenshot</h2>
        <div style={{ marginTop: '1.5rem' }}>
          {auth.status === 'loading' && <p className="quiet">Loading…</p>}
          {auth.status === 'unconfigured' && <Notice kind="error">Sign-in isn’t set up on this copy of the site.</Notice>}
          {auth.status === 'signed-out' && (
            <div className="stack">
              <p>Sign in with the account you use in the desktop app, so the $8 goes to the right wallet.</p>
              <SignIn returnTo="/switch/" />
            </div>
          )}
          {auth.status === 'signed-in' && <BountyUploader token={auth.session.access_token} />}
        </div>
      </section>
    </Page>
  );
}
