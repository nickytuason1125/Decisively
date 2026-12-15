/** /sprint works as an installed app; the worker only caches the shell. */
export function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
  addEventListener('load', () => { navigator.serviceWorker.register('/sw.js', { scope: '/sprint/' }).catch(() => {}); });
}
