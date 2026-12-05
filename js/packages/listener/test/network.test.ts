import { afterEach, describe, expect, it, vi } from 'vitest';
import { listenUrl, requestListen } from '../src/api';
import { StatsBeacon } from '../src/beacon';
import { HlsLane, failureFor } from '../src/lanes/hls';
import type { LaneFailure, LaneSink } from '../src/lanes/lane';
import type { AudioUnit } from '../src/media/unit';
import { FakeApi, FakeEdge } from './helpers/edge';

afterEach(() => vi.useRealTimers());

describe('/v1/listen', () => {
  it('posts the token and returns edges with the clock offset', async () => {
    const api = new FakeApi({ edges: [new FakeEdge('e1.test')], serverTimeMs: () => 1_000_000 });
    let t = 500;
    const r = await requestListen('https://api.test/', 'tok', { lane: 'auto' }, api.fetch, () => (t += 100));
    expect(r.response.edges[0]?.node).toBe('ntsm-wvtest-e1');
    expect(r.clockCorrected).toBe(true);
    expect(r.clockOffsetMs).toBe(1_000_000 + 10 - 700); // stamp near the end: one leg, capped at 10 ms
    expect(listenUrl('https://api.test/')).toBe('https://api.test/v1/listen');
  });

  it('maps refusals to error codes', async () => {
    const api = new FakeApi({ edges: [], status: 401 });
    await expect(requestListen('https://api.test', 'tok', {}, api.fetch)).rejects.toMatchObject({ code: 'unauthorized', status: 401 });
  });

  it('refuses a malformed answer', async () => {
    const bad: typeof fetch = async () => Response.json({ session_id: 1 });
    await expect(requestListen('https://api.test', 'tok', {}, bad)).rejects.toMatchObject({ code: 'listen_failed', message: /malformed/ });
  });

  it('reports an unreachable API', async () => {
    const down: typeof fetch = async () => {
      throw new TypeError('fetch failed');
    };
    await expect(requestListen('https://api.test', 'tok', {}, down)).rejects.toMatchObject({ code: 'listen_failed' });
  });
});

describe('stats beacon', () => {
  const sample = { session_id: 'ses_test', ts_ms: 1, lane: 'hls' as const, edge: 'e', region: 'r', underruns: 0, lost_parts: 0, received_parts: 1, bytes: 1, playing: true };

  it('posts queued samples with the stats key and follows a move', async () => {
    const api = new FakeApi({ edges: [], move: { reason: 'draining', edges: [] } });
    const moves: unknown[] = [];
    const b = new StatsBeacon({ url: 'https://api.test/v1/listen/stats', sessionId: 'ses_test', statsKey: 'sk', fetch: api.fetch, onMove: (m) => moves.push(m) });
    b.add(sample);
    b.add({ ...sample, ts_ms: 2 });
    await b.flush();
    expect(api.stats[0]).toMatchObject({ session_id: 'ses_test', stats_key: 'sk' });
    expect(api.stats[0]?.samples).toHaveLength(2);
    expect(moves).toEqual([{ reason: 'draining', edges: [] }]);
  });

  it('keeps samples after a failed post, bounded', async () => {
    const failing: typeof fetch = async () => new Response('no', { status: 500 });
    const b = new StatsBeacon({ url: 'https://api.test/v1/listen/stats', sessionId: 's', statsKey: 'k', fetch: failing, onMove: () => undefined });
    for (let i = 0; i < 30; i += 1) b.add({ ...sample, ts_ms: i });
    await b.flush();
    expect(b.failed).toBe(1);
    expect(b.body([], false).samples).toEqual([]);
    const sent: string[] = [];
    b.final(undefined);
    const b2 = new StatsBeacon({ url: 'u', sessionId: 's', statsKey: 'k', fetch: failing, onMove: () => undefined, sendBeacon: (_u, data) => (sent.push(String(data instanceof Blob)), true) });
    b2.add(sample);
    expect(b2.final({ ...sample, playing: false })).toBe(true);
    expect(sent).toEqual(['true']);
  });
});

function collect() {
  const units: AudioUnit[] = [];
  const failures: LaneFailure[] = [];
  let lost = 0;
  let parts = 0;
  const sink: LaneSink = {
    units: (u, r) => {
      units.push(...u);
      parts += r.parts;
    },
    lost: (n) => {
      lost += n;
    },
    arrival: () => undefined,
    failure: (f) => failures.push(f),
  };
  return { sink, units, failures, lost: () => lost, parts: () => parts };
}

const hints = { codec: 'pcm' as const, channels: 2, sampleRate: 48000, frameSamples: 48 };

async function until(cond: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 2));
  }
}

describe('LL-HLS lane against a Needletail edge', () => {
  it('reads tail batches in order, starting behind the live edge, with the session as CMCD', async () => {
    const edge = new FakeEdge('e1.test', { head: 5000 });
    const api = new FakeApi({ edges: [edge] });
    const c = collect();
    const lane = new HlsLane({ url: 'https://e1.test/live/3001/stream.m3u8', sessionId: 'ses_test', hints, fetch: api.fetch, sink: c.sink, startBehindMs: 20, batchMs: 10, mode: 'auto' });
    await lane.start();
    expect(lane.mode).toBe('tail');
    await until(() => c.units.length >= 30);
    lane.stop();
    const pts = c.units.map((u) => u.ptsSamples as number);
    expect(pts[0]).toBe(4981 * 48); // 20 parts behind 5000
    expect(pts.every((p, i) => i === 0 || p === (pts[i - 1] as number) + 48)).toBe(true);
    const tail = edge.requests.find((r) => r.includes('/tail'))!;
    expect(tail).toContain('after=4980');
    // The first request takes the start backlog (20 parts behind) at once, then K=10 per request.
    expect(tail).toContain('parts=20');
    const later = edge.requests.filter((r) => r.includes('/tail')).slice(1);
    if (later.length) expect(later[0]).toContain('parts=10');
    expect(decodeURIComponent(tail)).toContain('CMCD=sid="ses_test"');
    expect(c.units[0]?.publishedUnixMs).toBeTypeOf('number');
  });

  it('counts skipped parts when the edge says where a batch starts', async () => {
    const edge = new FakeEdge('e1.test', { sequenceHeaders: true, skipFirst: 3 });
    const c = collect();
    const lane = new HlsLane({ url: 'https://e1.test/live/3001/stream.m3u8', sessionId: 's', hints, fetch: new FakeApi({ edges: [edge] }).fetch, sink: c.sink, startBehindMs: 5, batchMs: 5, mode: 'tail' });
    await lane.start();
    await until(() => c.units.length >= 10);
    lane.stop();
    expect(c.lost()).toBe(3);
  });

  it('counts skipped parts from x-sequence alone (the only sequence header Needletail exposes cross-origin)', async () => {
    const edge = new FakeEdge('e1.test', { sequenceHeaders: true, skipFirst: 3 });
    const inner = new FakeApi({ edges: [edge] }).fetch;
    const crossOrigin: typeof fetch = async (input, init) => {
      const res = await inner(input, init);
      const end = res.headers.get('x-sequence-end');
      if (end === null) return res;
      const headers = new Headers();
      headers.set('x-sequence', end);
      return new Response(await res.arrayBuffer(), { status: res.status, headers });
    };
    const c = collect();
    const lane = new HlsLane({ url: 'https://e1.test/live/3001/stream.m3u8', sessionId: 's', hints, fetch: crossOrigin, sink: c.sink, startBehindMs: 5, batchMs: 5, mode: 'tail' });
    await lane.start();
    await until(() => c.units.length >= 10);
    lane.stop();
    expect(c.lost()).toBe(3);
    const pts = c.units.map((u) => u.ptsSamples as number);
    expect(pts.slice(1).every((p, i) => p > (pts[i] as number))).toBe(true);
  });

  it('uses a playlist request sent ahead (playlistPrefetch) instead of a new one', async () => {
    const edge = new FakeEdge('e1.test', { head: 5000 });
    const api = new FakeApi({ edges: [edge] });
    const url = 'https://e1.test/live/3001/stream.m3u8';
    const playlistPrefetch = api.fetch(`${url}?CMCD=${encodeURIComponent('sid="s"')}`);
    const c = collect();
    const lane = new HlsLane({ url, sessionId: 's', hints, fetch: api.fetch, sink: c.sink, startBehindMs: 5, batchMs: 5, mode: 'tail', playlistPrefetch });
    await lane.start();
    await until(() => c.units.length >= 5);
    lane.stop();
    expect(edge.requests.filter((r) => r.startsWith('/live/3001/stream.m3u8')).length).toBe(1);
  });

  it('falls back to blocking playlist reloads and parts when the edge has no tail route', async () => {
    const edge = new FakeEdge('e1.test', { noTail: true });
    const c = collect();
    const lane = new HlsLane({ url: 'https://e1.test/live/3001/stream.m3u8', sessionId: 's', hints, fetch: new FakeApi({ edges: [edge] }).fetch, sink: c.sink, startBehindMs: 5, batchMs: 10, mode: 'auto' });
    await lane.start();
    await until(() => c.units.length >= 12);
    lane.stop();
    expect(lane.mode).toBe('parts');
    expect(edge.requests.some((r) => r.includes('_HLS_msn='))).toBe(true);
    expect(edge.requests.some((r) => /part\d+\.bin/.test(r))).toBe(true);
    expect(c.units[0]?.ptsSamples).toBe(4996 * 48);
  });

  it('reports a draining edge (redirected requests) and keeps reading', async () => {
    const edge = new FakeEdge('e1.test', { redirectTo: 'e2.test' });
    const c = collect();
    const lane = new HlsLane({ url: 'https://e1.test/live/3001/stream.m3u8', sessionId: 's', hints, fetch: new FakeApi({ edges: [edge] }).fetch, sink: c.sink, startBehindMs: 5, batchMs: 5, mode: 'auto' });
    await lane.start();
    await until(() => c.units.length >= 5);
    lane.stop();
    expect(c.failures[0]).toMatchObject({ kind: 'drain', recoverable: true });
    expect(c.failures).toHaveLength(1);
  });

  it('refuses to start on a busy edge and names the alternates', async () => {
    const edge = new FakeEdge('e1.test', { status: 429 });
    const lane = new HlsLane({ url: 'https://e1.test/live/3001/stream.m3u8', sessionId: 's', hints, fetch: new FakeApi({ edges: [edge] }).fetch, sink: collect().sink, startBehindMs: 5, batchMs: 5, mode: 'auto' });
    await expect(lane.start()).rejects.toMatchObject({ failure: { kind: 'overload', alternates: ['https://other.example/live/3001/stream.m3u8'] } });
  });

  it('classifies edge answers', () => {
    expect(failureFor(new Response('', { status: 503 }), 'https://e/live/1/tail').kind).toBe('unavailable');
    expect(failureFor(new Response('', { status: 410 }), 'https://e/x').kind).toBe('drain');
  });
});
