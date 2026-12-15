import '../styles.css';
import type { ReactElement } from 'react';
import { StrictMode } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';

/** Hydrate the prerendered page, or render fresh in `vite dev`. */
export function mount(app: ReactElement) {
  const root = document.getElementById('root')!;
  const tree = <StrictMode>{app}</StrictMode>;
  if (root.firstElementChild) hydrateRoot(root, tree);
  else createRoot(root).render(tree);
}
