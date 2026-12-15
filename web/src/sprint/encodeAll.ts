import { pool } from '../lib/stream.ts';
import type { EncodeResult } from './webpWorker.ts';

/** Encode on a small pool of workers, reporting progress as photos finish. */
export async function encodeAll(files: File[], onDone: (n: number) => void): Promise<EncodeResult[]> {
  const lanes = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
  const workers = Array.from({ length: lanes }, () => new Worker(new URL('./webpWorker.ts', import.meta.url), { type: 'module' }));
  let done = 0;
  try {
    return await pool(files, lanes, (file, i) => new Promise<EncodeResult>((resolve) => {
      const w = workers[i % lanes];
      const onMsg = (e: MessageEvent<EncodeResult>) => {
        if (e.data.id !== i) return;
        w.removeEventListener('message', onMsg);
        onDone(++done);
        resolve(e.data);
      };
      w.addEventListener('message', onMsg);
      w.postMessage({ id: i, file });
    }));
  } finally {
    workers.forEach((w) => w.terminate());
  }
}
