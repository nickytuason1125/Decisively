import { useState, type ReactNode } from 'react';
import { BRAND } from '../lib/config.ts';

export type PageId = 'index' | 'switch' | 'contests' | 'sprint' | 'dashboard' | 'app';

const NAV: { id: PageId; href: string; label: string }[] = [
  { id: 'index', href: '/#pricing', label: 'Pricing' },
  { id: 'contests', href: '/contests/', label: 'Contests' },
  { id: 'switch', href: '/switch/', label: 'Switching from Aftershoot' },
  { id: 'app', href: '/app/', label: 'Open the app' },
  { id: 'sprint', href: '/sprint/', label: 'Sprint on your phone' },
  { id: 'dashboard', href: '/dashboard/', label: 'Your wallet' },
];

/** A circled frame: the mark a photographer makes on a contact sheet. */
export function Mark() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="5" y="7" width="14" height="10" rx="1.5" fill="currentColor" />
      <path d="M3.5 12.2c.2-5 4.3-8.4 9.4-8 5 .4 8.3 4 7.7 8.6-.6 4.4-4.9 7.1-9.6 6.6-4.4-.5-7.3-3.3-7.4-7.6" fill="none" stroke="#d21f1b" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function SiteHeader({ page }: { page: PageId }) {
  return (
    <header className="site-header">
      <div className="wrap">
        <a className="wordmark" href="/"><Mark />{BRAND}</a>
        <nav className="site-nav" aria-label="Main">
          {NAV.map((n) => (
            <a key={n.id} href={n.href} aria-current={n.id === page && page !== 'index' ? 'page' : undefined}>{n.label}</a>
          ))}
        </nav>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="wrap">
        <nav aria-label="Footer">
          <a href="/#pricing">Pricing</a>
          <a href="/contests/">Contests</a>
          <a href="/switch/">Switching from Aftershoot</a>
          <a href="/SKILL.md">SKILL.md for agents</a>
          <a href="/llms.txt">llms.txt</a>
        </nav>
        <p>Credit never expires. There is no subscription to cancel.</p>
      </div>
    </footer>
  );
}

export function Page({ id, children }: { id: PageId; children: ReactNode }) {
  return (
    <>
      <SiteHeader page={id} />
      <main className="wrap">{children}</main>
      <SiteFooter />
    </>
  );
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="btn copy" onClick={async () => {
      try {
        await navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1800);
      } catch { /* clipboard blocked: the text is still selectable */ }
    }}>
      <span aria-live="polite">{done ? 'Copied' : label}</span>
    </button>
  );
}

export function Notice({ kind = 'info', children }: { kind?: 'info' | 'error' | 'ok'; children: ReactNode }) {
  return <div className={`notice ${kind === 'info' ? '' : kind}`} role={kind === 'error' ? 'alert' : 'status'}>{children}</div>;
}
