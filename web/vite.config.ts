import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// One HTML file per route: Cloudflare Pages serves /contests/ from
// contests/index.html, and each page is prerendered at build time.
const pages = ['index', 'switch', 'contests', 'sprint', 'dashboard', 'app'];

export default defineConfig({
  plugins: [react()],
  server: { port: 5180, strictPort: true, fs: { allow: ['..'] } },
  preview: { port: 5180, strictPort: true },
  worker: { format: 'es' },
  build: {
    // Public site: no source maps, no console output, no debugger statements.
    sourcemap: false,
    rollupOptions: {
      input: Object.fromEntries(pages.map((p) => [p, resolve(import.meta.dirname, p === 'index' ? 'index.html' : `${p}/index.html`)])),
      output: { minify: { compress: { dropConsole: true, dropDebugger: true } } },
    },
  },
});
