import { useEffect, useState } from 'react';
import { DEFAULT_RATE_CARD, type RateCard } from '../../../billing/shared/src/index.ts';
import { AftershootSavingsCalculator } from '../components/AftershootSavingsCalculator.tsx';
import { ContactSheet } from '../components/ContactSheet.tsx';
import { CopyButton, Page } from '../components/Chrome.tsx';
import { fetchRateCard } from '../lib/api.ts';
import { DOWNLOAD_MAC_URL, DOWNLOAD_WINDOWS_URL } from '../lib/config.ts';
import { formatUsd, perShootCents } from '../lib/savings.ts';

const CLI = `# What would this shoot cost? Free, nothing is charged.
firstcut quote --dir ~/Shoots/2027-03-12-wedding --mode cull --json

# Cull it, and never spend more than $5 on this run.
firstcut run --dir ~/Shoots/2027-03-12-wedding --mode cull \\
  --slot workhorse --max-spend 5 --json`;

function AppleLogo() {
  return <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M16.4 12.6c0-2.5 2-3.7 2.1-3.8-1.2-1.7-3-1.9-3.6-2-1.5-.2-3 .9-3.8.9s-2-.9-3.3-.8c-1.7 0-3.3 1-4.2 2.5-1.8 3.1-.5 7.7 1.3 10.2.8 1.2 1.8 2.6 3.1 2.6 1.3-.1 1.7-.8 3.3-.8 1.5 0 1.9.8 3.3.8 1.4 0 2.2-1.2 3-2.4 1-1.4 1.4-2.7 1.4-2.8-.1 0-2.6-1-2.6-4.4zM14 5.1c.7-.8 1.1-1.9 1-3.1-1 .1-2.2.7-2.9 1.5-.6.7-1.2 1.9-1 3 1.1.1 2.2-.6 2.9-1.4z"/></svg>;
}
function WindowsLogo() {
  return <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M2 4.3 10 3.2v7.7H2zm9-1.2L22 1.5v9.4H11zM2 12h8v7.8l-8-1.1zm9 0h11v10.5l-11-1.6z"/></svg>;
}

export function Landing() {
  const [card, setCard] = useState<RateCard>(DEFAULT_RATE_CARD);
  useEffect(() => { fetchRateCard().then(setCard); }, []);
  const wedding = perShootCents(card, 3000, false);

  return (
    <Page id="index">
      <section className="hero">
        <div className="stack" style={{ ['--gap' as string]: '1.5rem' }}>
          <h1>Pay per shoot, not per month.</h1>
          <p className="lead">
            Decisively looks at every frame and marks the keepers, the near misses and the rejects.
            A 3,000-frame wedding costs <span className="num">{formatUsd(wedding)}</span>. Your credit never
            expires, and a month you don’t shoot costs nothing.
          </p>
          <div className="platforms">
            <a className="btn btn-primary" href={DOWNLOAD_MAC_URL}>
              <AppleLogo /><span>Download for macOS<small>Apple Silicon, M1 to M4</small></span>
            </a>
            <a className="btn" href={DOWNLOAD_WINDOWS_URL}>
              <WindowsLogo /><span>Download for Windows<small>64-bit, Windows 10 and 11</small></span>
            </a>
          </div>
          <p className="platform-note">On an Intel Mac? A lighter version for Intel is coming soon.</p>
        </div>
        <ContactSheet />
      </section>

      <section className="band" id="pricing" aria-labelledby="pricing-h">
        <h2 id="pricing-h">What a year of shoots costs</h2>
        <p className="lead quiet" style={{ marginTop: '0.75rem' }}>
          Move the sliders to match your year. Top up in $15, $35 or $75 amounts, plus a {card.topupFeeBps / 100}% payment fee shown at checkout.
        </p>
        <AftershootSavingsCalculator />
      </section>

      <section className="band" aria-labelledby="agents-h">
        <div className="agents">
          <div className="stack">
            <h2 id="agents-h">For AI agents and power users</h2>
            <p>
              Everything in the app also runs from a terminal, so Claude Code, Antigravity or your own scripts can cull a
              folder and package contest entries. Set a spending cap on every run; the command stops before it costs more.
            </p>
            <p>
              Point your agent at <a href="/SKILL.md">decisively.studio/SKILL.md</a> and it can set itself up. Create an access
              token in <a href="/dashboard/">your wallet</a>; you can use your own Gemini, Anthropic or OpenRouter key too.
            </p>
          </div>
          <div className="code">
            <CopyButton text={CLI} />
            <pre><code>{CLI}</code></pre>
          </div>
        </div>
      </section>
    </Page>
  );
}
