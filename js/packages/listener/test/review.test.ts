// Regression tests for the review fixes (24 Nov 2026): hung edges, stop()
// during play(), beacon refusals, non-finite stats, concurrent moves.

import { afterEach, describe, expect, it } from 'vitest';
import { connect } from '../src/index';
import { HlsLane } from '../src/lanes/hls';
import type { LaneFailure, LaneSink } from '../src/lanes/lane';
import { StatsBeacon } from '../src/beacon';
import { toBeaconSample, buildStats, Counters } from '../src/stats';
import { FakeApi, FakeEdge } from './helpers/edge';
import { FakeAudio } from './helpers/audio';

let audio: FakeAudio | undefined;
afterEach(() => {
  audio?.uninstall();
  audio = undefined;
});

async function until(cond: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** A fetch that never answers (until aborted): a dead edge behind a live TCP path. */
function hangingFetch(): typeof fetch {
  return (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    });
}

function sinkCollect() {
  const failures: LaneFailure[] = [];
  const sink: LaneSink = { units: () => undefined, lost: () => undefined, arrival: () => undefined, failure: (f) => failures.push(f) };
  return { sink, failures };
}

const hints = { codec: 'pcm' as const, channels: 2, sampleRate: 48000, frameSamples: 48 };

describe('review fixes', () => {
  it('HLS start() fails when the edge never answers', async () => {
    const c = sinkCollect();
    const lane = new HlsLane({ url: 'https://dead.test/live/1/stream.m3u8', sessionId: 's', hints, fetch: hangingFetch(), sink: c.sink, startBehindMs: 5, batchMs: 5, mode: 'auto', startTimeoutMs: 50 });
    await expect(lane.start()).rejects.toThrow(/did not answer within 50 ms/);
  });

  it('HLS lane fails (watchdog) when a read hangs after start', async () => {
    const edge = new FakeEdge('e1.test');
    const api = new FakeApi({ edges: [edge] });
    let hang = false;
    const fetchImpl: typeof fetch = (input, init) => (hang ? hangingFetch()(input, init) : api.fetch(input, init));
    const c = sinkCollect();
    const lane = new HlsLane({ url: 'https://e1.test/live/3001/stream.m3u8', sessionId: 's', hints, fetch: fetchImpl, sink: c.sink, startBehindMs: 5, batchMs: 5, mode: 'tail', stallFailMs: 100 });
    await lane.start();
    hang = true;
    await until(() => c.failures.length > 0, 3000);
    expect(c.failures[0]).toMatchObject({ kind: 'unavailable', recoverable: false });
    expect(c.failures[0]?.message).toMatch(/hung/);
    expect(c.failures).toHaveLength(1);
    lane.stop();
  });

  it('stop() while play() is starting leaves no timers, lanes or beacons running', async () => {
    const edge = new FakeEdge('e1.test');
    const api = new FakeApi({ edges: [edge] });
    audio = new FakeAudio();
    audio.install();
    const listener = await connect('https://api.test', 'tok', { fetch: api.fetch, AudioContext: audio.AudioContext, hlsBatchMs: 5 });
    const playing = listener.play();
    await listener.stop();
    await playing;
    expect(listener.state).toBe('stopped');
    const requests = edge.requests.length;
    const beacons = api.stats.length;
    await new Promise((r) => setTimeout(r, 100));
    expect(edge.requests.length).toBe(requests);
    expect(api.stats.length).toBe(beacons);
  });

  it('a failure of the playing edge while a move target connects does not start a second, leaked move', async () => {
    // e1 drains (redirects to itself), so a move to e2 starts; e2 answers slowly,
    // and e1 fails outright while e2 is still connecting.
    const e1 = new FakeEdge('e1.test', { redirectTo: 'e1.test' });
    const e2 = new FakeEdge('e2.test');
    const e3 = new FakeEdge('e3.test');
    const api = new FakeApi({ edges: [e1, e2, e3] });
    const slow: typeof fetch = async (input, init) => {
      const host = new URL(String(input)).host;
      if (host === 'e2.test' && e2.requests.length === 0) {
        (e1.o as { status?: number }).status = 503;
        await new Promise((r) => setTimeout(r, 150));
      }
      return api.fetch(input, init);
    };
    audio = new FakeAudio();
    audio.install();
    const listener = await connect('https://api.test', 'tok', { fetch: slow, AudioContext: audio.AudioContext, hlsBatchMs: 5, beacon: false });
    await listener.play();
    await until(() => listener.edge?.node === 'ntsm-wvtest-e2');
    await new Promise((r) => setTimeout(r, 100));
    expect(e3.requests).toHaveLength(0);
    const e2reqs = e2.requests.length;
    await new Promise((r) => setTimeout(r, 50));
    expect(e2.requests.length).toBeGreaterThan(e2reqs);
    expect(listener.stats().lane).toBe('hls');
    await listener.stop();
  });
});

describe('beacon review fixes', () => {
  const sample = { session_id: 's', ts_ms: 1, lane: 'hls' as const, edge: 'e', region: 'r', underruns: 0, lost_parts: 0, received_parts: 1, bytes: 1, playing: true };

  it('drops samples the API refuses (4xx) instead of resending them forever', async () => {
    let posts = 0;
    const refusing: typeof fetch = async () => {
      posts += 1;
      return Response.json({ error: { code: 'invalid_body', message: 'x' } }, { status: 400 });
    };
    const b = new StatsBeacon({ url: 'https://api.test/v1/listen/stats', sessionId: 's', statsKey: 'k', fetch: refusing, onMove: () => undefined });
    b.add(sample);
    await b.flush();
    await b.flush();
    expect(posts).toBe(1);
    expect(b.dropped).toBe(1);
  });

  it('sends the final beacon once', () => {
    const sent: unknown[] = [];
    const b = new StatsBeacon({ url: 'u', sessionId: 's', statsKey: 'k', fetch: async () => new Response(null), onMove: () => undefined, sendBeacon: (_u, d) => (sent.push(d), true) });
    expect(b.final(sample)).toBe(true);
    expect(b.final(sample)).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it('leaves non-finite numbers out of the wire sample', () => {
    const view = buildStats(
      { sessionId: 's', lane: 'hls', edge: 'e', region: 'r', playing: true, targetMs: 60, latencyMs: Number.NaN, bufferMs: Number.POSITIVE_INFINITY, clockOffsetMs: 0, clockCorrected: false, codec: 'pcm' },
      new Counters(),
      48000,
      1,
    );
    const wire = toBeaconSample(view);
    expect('latency_ms' in wire).toBe(false);
    expect('buffer_ms' in wire).toBe(false);
  });
});
