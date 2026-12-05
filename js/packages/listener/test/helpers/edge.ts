// A fake Wavey API and Needletail edge behind a fetch function.

import type { ListenEdge, ListenResponse, ListenStatsRequest, ListenStatsResponse } from '@wavey/protocol';
import { concat, needletailPlaylist, soundKitPcmPart } from './media';

export interface FakeEdgeOptions {
  /** Newest part the edge holds. */
  head?: number;
  /** Parts the edge advances per tail request answered. */
  advance?: number;
  /** Answer tail requests with 404 (an edge without the tail route). */
  noTail?: boolean;
  /** Redirect playlist/tail requests (draining edge). */
  redirectTo?: string;
  /** Answer everything with this status. */
  status?: number;
  /** Expose x-sequence-start/end (same-origin page or a CORS fix on the edge). */
  sequenceHeaders?: boolean;
  /** Skip this many parts at the start of the first tail answer (an evicted window). */
  skipFirst?: number;
}

export class FakeEdge {
  head: number;
  readonly o: FakeEdgeOptions;
  readonly requests: string[] = [];
  private skipped = false;

  constructor(readonly host: string, options: FakeEdgeOptions = {}) {
    this.o = options;
    this.head = options.head ?? 5000;
  }

  handle(url: URL): Response {
    this.requests.push(url.pathname + url.search);
    if (this.o.status) return new Response('no', { status: this.o.status, headers: { 'x-needletail-alternate-edges': 'https://other.example/live/3001/stream.m3u8' } });
    const redirected = (res: Response) => {
      if (!this.o.redirectTo) return res;
      Object.defineProperty(res, 'redirected', { value: true });
      Object.defineProperty(res, 'url', { value: `https://${this.o.redirectTo}${url.pathname}` });
      return res;
    };
    if (url.pathname.endsWith('/stream.m3u8')) {
      return redirected(new Response(needletailPlaylist({ first: this.head - 50, last: this.head, pdtMs: Date.now() - 51 }), { status: 200 }));
    }
    if (url.pathname.endsWith('/tail')) {
      if (this.o.noTail) return new Response('not found', { status: 404 });
      const after = Number(url.searchParams.get('after'));
      const parts = Number(url.searchParams.get('parts'));
      let start = after + 1;
      if (this.o.skipFirst && !this.skipped) {
        this.skipped = true;
        start += this.o.skipFirst;
      }
      const end = start + parts - 1;
      this.head = Math.max(this.head, end + (this.o.advance ?? 0));
      const body = concat(...Array.from({ length: parts }, (_, i) => soundKitPcmPart(start + i)));
      const headers: Record<string, string> = { 'content-type': 'application/octet-stream' };
      if (this.o.sequenceHeaders) {
        headers['x-sequence-start'] = String(start);
        headers['x-sequence-end'] = String(end);
      }
      return redirected(new Response(body as BodyInit, { status: 200, headers }));
    }
    const part = /\/part(\d+)\.bin$/.exec(url.pathname);
    if (part) {
      const seq = Number(part[1]);
      if (seq > this.head) this.head = seq;
      return new Response(soundKitPcmPart(seq) as BodyInit, { status: 200 });
    }
    return new Response('not found', { status: 404 });
  }
}

export interface FakeApiOptions {
  edges: FakeEdge[];
  codec?: 'pcm' | 'opus' | 'opus-custom' | 'flac';
  status?: number;
  move?: ListenStatsResponse['move'];
  serverTimeMs?: () => number;
  wt?: boolean;
}

export class FakeApi {
  readonly stats: ListenStatsRequest[] = [];
  readonly listens: unknown[] = [];
  readonly o: FakeApiOptions;

  constructor(options: FakeApiOptions) {
    this.o = options;
  }

  edge(e: FakeEdge, i: number): ListenEdge {
    return {
      node: `ntsm-wvtest-e${i + 1}`,
      region: 'us-east',
      site: 'newark',
      distance_km: 12,
      load: 0.1,
      lanes: {
        hls: { url: `https://${e.host}/live/3001/stream.m3u8` },
        ...(this.o.wt ? { wt: { url: `https://${e.host}:4443/wt`, aep1_session_id: '1795521600000000000' } } : {}),
      },
    };
  }

  listenResponse(exclude: string[] = []): ListenResponse {
    return {
      session_id: 'ses_test',
      stream: { id: 'str_1', name: 'main', codec: this.o.codec ?? 'pcm', frame_us: 1000, bitrate: 2_304_000, channels: 2, sample_rate: 48000 },
      edges: this.o.edges.map((e, i) => this.edge(e, i)).filter((e) => !exclude.includes(e.node)),
      stats_url: 'https://api.test/v1/listen/stats',
      stats_key: 'sk_test',
      stats_interval_s: 5,
      ttl_s: 3600,
      ...(this.o.serverTimeMs ? { server_time_ms: this.o.serverTimeMs() } : {}),
    };
  }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    if (url.host === 'api.test') {
      if (url.pathname === '/v1/listen') {
        if (this.o.status) return Response.json({ error: { code: 'unauthorized', message: 'bad token' } }, { status: this.o.status });
        const body = JSON.parse(String(init?.body ?? '{}')) as { exclude_edges?: string[] };
        this.listens.push(body);
        return Response.json(this.listenResponse(body.exclude_edges));
      }
      if (url.pathname === '/v1/listen/stats') {
        this.stats.push(JSON.parse(String(init?.body)) as ListenStatsRequest);
        return Response.json({ ok: true, ...(this.o.move ? { move: this.o.move } : {}) });
      }
    }
    const edge = this.o.edges.find((e) => e.host === url.host);
    if (!edge) throw new TypeError(`fetch failed: ${url.host}`);
    if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    // Let the event loop breathe, as a network would.
    await new Promise((r) => setTimeout(r, 1));
    // An aborted request rejects (a request sent before stop() must not count as one made after it).
    if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    return edge.handle(url);
  };
}
