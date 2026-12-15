// Server-sent events over fetch (EventSource can't POST or send headers),
// plus a small bounded-concurrency pool.

export interface SseEvent { event: string; data: string }

/** Parse an SSE byte stream into events. Handles chunks split anywhere. */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let raw = '';
  for (;;) {
    const { value, done } = await reader.read();
    raw += decoder.decode(value, { stream: !done });
    // Hold a trailing \r: its \n may be in the next chunk.
    const hold = !done && raw.endsWith('\r') ? 1 : 0;
    buf += raw.slice(0, raw.length - hold).replace(/\r\n?/g, '\n');
    raw = raw.slice(raw.length - hold);
    let cut: number;
    while ((cut = buf.indexOf('\n\n')) !== -1) {
      const block = buf.slice(0, cut);
      buf = buf.slice(cut + 2);
      let event = 'message';
      const data: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith(':')) continue;
        const i = line.indexOf(':');
        const field = i === -1 ? line : line.slice(0, i);
        const val = i === -1 ? '' : line.slice(i + 1).replace(/^ /, '');
        if (field === 'event') event = val;
        else if (field === 'data') data.push(val);
      }
      if (data.length) yield { event, data: data.join('\n') };
    }
    if (done) return;
  }
}

/** Run `fn` over items with at most `limit` in flight; results keep input order. */
export async function pool<T, R>(items: readonly T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
