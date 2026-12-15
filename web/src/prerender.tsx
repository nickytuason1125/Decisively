// Build-time only: renders each page to HTML so it reads without JavaScript
// and search engines see real content.
import type { ReactElement } from 'react';
import { StrictMode } from 'react';
import { renderToString } from 'react-dom/server';
import { Contests } from './pages/Contests.tsx';
import { Dashboard } from './pages/Dashboard.tsx';
import { Landing } from './pages/Landing.tsx';
import { Sprint } from './pages/Sprint.tsx';
import { Switch } from './pages/Switch.tsx';

const pages: Record<string, () => ReactElement> = {
  index: () => <Landing />, switch: () => <Switch />, contests: () => <Contests />,
  sprint: () => <Sprint />, dashboard: () => <Dashboard />,
};

export function render(page: string): string {
  return renderToString(<StrictMode>{pages[page]()}</StrictMode>);
}
export const pageIds = Object.keys(pages);
