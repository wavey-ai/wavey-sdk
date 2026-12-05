// A Needletail edge whose head advances with real time (one 1 ms part per
// ms), behind a link that adds latency per request and a cost per part
// delivered, so a reader can be made to fall behind the live edge.

import { concat, needletailPlaylist, soundKitPcmPart } from './media';

export interface LiveEdgeOptions {
  /** Added to every request, ms (half an RTT each way, in effect). */
  delayMs?: number;
  /** Link cost per part delivered in a tail batch, ms (above 1 the link is slower than real time). */
  msPerPart?: number;
  /** Parts the edge keeps; older ones are evicted (a reader past them skips). */
  window?: number;
  /** Largest K the edge accepts; above it a tail request gets 400 (av-mesh: K above the retained window). */
  maxParts?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class LiveEdge {
  readonly t0 = Date.now();
  readonly base = 10_000;
  /** Head minus the reader's `after` at each tail request. */
  readonly lags: number[] = [];
  readonly requests: string[] = [];

  constructor(
    readonly host: string,
    readonly o: LiveEdgeOptions = {},
  ) {}

  get head(): number {
    return this.base + (Date.now() - this.t0);
  }

  async handle(url: URL, signal?: AbortSignal | null): Promise<Response> {
    this.requests.push(url.pathname + url.search);
    if (this.o.delayMs) await sleep(this.o.delayMs);
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if (url.pathname.endsWith('/stream.m3u8')) {
      const head = this.head;
      return new Response(needletailPlaylist({ first: head - 50, last: head, pdtMs: Date.now() - 51 }), { status: 200 });
    }
    if (url.pathname.endsWith('/tail')) {
      const after = Number(url.searchParams.get('after'));
      const parts = Number(url.searchParams.get('parts'));
      if (this.o.maxParts !== undefined && parts > this.o.maxParts) return new Response('bad parts', { status: 400 });
      this.lags.push(this.head - after);
      const window = this.o.window ?? 30_000;
      const start = Math.max(after + 1, this.head - window + 1);
      const end = start + parts - 1;
      // The edge blocks until the batch's last part exists.
      while (this.head < end) {
        if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
        await sleep(1);
      }
      if (this.o.msPerPart) await sleep(this.o.msPerPart * parts);
      if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
      const body = concat(...Array.from({ length: parts }, (_, i) => soundKitPcmPart(start + i)));
      return new Response(body as BodyInit, {
        status: 200,
        headers: { 'content-type': 'application/octet-stream', 'x-sequence-start': String(start), 'x-sequence-end': String(end), 'x-sequence': String(end) },
      });
    }
    return new Response('not found', { status: 404 });
  }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    if (url.host !== this.host) throw new TypeError(`fetch failed: ${url.host}`);
    return this.handle(url, init?.signal);
  };
}
