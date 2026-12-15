// Inject each prerendered page into its built HTML shell, then drop the SSR bundle.
import { readFile, rm, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const { render, pageIds } = await import(pathToFileURL(resolve(root, 'dist-ssr/prerender.js')).href);
for (const id of pageIds) {
  const file = resolve(root, 'dist', id === 'index' ? 'index.html' : `${id}/index.html`);
  const html = await readFile(file, 'utf8');
  if (!html.includes('<!--app-->')) throw new Error(`${file} has no <!--app--> placeholder`);
  await writeFile(file, html.replace('<!--app-->', render(id)));
  console.log(`prerendered ${id}`);
}
await rm(resolve(root, 'dist-ssr'), { recursive: true, force: true });
