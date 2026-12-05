// Resync to the live edge: a listener that cannot keep up (the far-region
// browsers of 24 Nov fell 100 s behind) jumps back to live instead of
// falling further behind, and counts what it skipped.

import { afterEach, describe, expect, it } from 'vitest';
import { connect, type ResyncEvent } from '../src/index';
import { HlsLane } from '../src/lanes/hls';
import type { LaneSink } from '../src/lanes/lane';
import type { AudioUnit } from '../src/media/unit';
import { placeTailBatch, splitTailParts, tailHeaders, tailUrl } from '../src/hls/tail';
import { FakeApi, FakeEdge } from './helpers/edge';
import { FakeAudio } from './helpers/audio';
import { LiveEdge } from './helpers/live-edge';
import { concat, soundKitPcmPart } from './helpers/media';

let audio: FakeAudio | undefined;
afterEach(() => {
  audio?.uninstall();
  audio = undefined;
});

async function until(cond: () => boolean, ms = 4000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

const hints = { codec: 'pcm' as const, channels: 2, sampleRate: 48000, frameSamples: 48 };

describe('tail batches (shared with the CLI)', () => {
  it('builds the tail URL next to the playlist and caps K at 200', () => {
    expect(tailUrl('https://e.test/live/3001/stream.m3u8?x=1', 41, 500)).toBe('https://e.test/live/3001/tail?after=41&parts=200');
    expect(tailUrl('https://e.test/live/3001/stream.m3u8', 41, 5, { CMCD: 'sid="s"' })).toContain('CMCD=');
  });

  it('places a batch from its headers, or from x-sequence and the part count', () => {
    const h = new Headers({ 'x-sequence-start': '105', 'x-sequence-end': '109' });
    expect(tailHeaders((n) => h.get(n))).toEqual({ start: 105, end: 109 });
    expect(placeTailBatch({ after: 100, requested: 5, start: 105, end: 109 })).toMatchObject({ first: 105, last: 109, count: 5, skipped: 4 });
    // x-sequence alone (cross-origin), 5 parts in the body but end - after = 9: the batch started past a hole.
    const x = new Headers({ 'x-sequence': '109' });
    const seq = tailHeaders((n) => x.get(n));
    expect(placeTailBatch({ after: 100, requested: 5, ...seq, units: 5 })).toMatchObject({ first: 105, count: 5, skipped: 4, derivedStart: true });
    expect(placeTailBatch({ after: 100, requested: 5 })).toMatchObject({ first: 101, last: 105, count: 5, skipped: 0 });
  });

  it('splits SoundKit parts back out of a batch', () => {
    const parts = [soundKitPcmPart(1), soundKitPcmPart(2), soundKitPcmPart(3)];
    const split = splitTailParts(concat(...parts));
    expect(split?.map((p) => p.length)).toEqual(parts.map((p) => p.length));
    expect(splitTailParts(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]))).toBeUndefined();
  });
});

describe('LL-HLS lane: how far behind, and resync()', () => {
  it('reports how far behind the edge it is on a slow link, and jumps to live on resync()', async () => {
    // 3 ms of link time per 1 ms part: the reader falls behind at about 2/3 of real time.
    const edge = new LiveEdge('e1.test', { delayMs: 5, msPerPart: 3 });
    const behind: number[] = [];
    const units: AudioUnit[] = [];
    const resynced: { parts: number; ms: number }[] = [];
    let lost = 0;
    const sink: LaneSink = {
      units: (u, r) => {
        units.push(...u);
        if (r.behindMs !== undefined) behind.push(r.behindMs);
      },
      lost: (n) => void (lost += n),
      arrival: () => undefined,
      failure: () => undefined,
      resynced: (s) => void resynced.push(s),
    };
    const lane = new HlsLane({ url: 'https://e1.test/live/3001/stream.m3u8', sessionId: 's', hints, fetch: edge.fetch, sink, startBehindMs: 20, batchMs: 5, mode: 'tail', behindProbeMs: 100 });
    await lane.start();
    await until(() => behind.some((b) => b > 300));
    const before = units.length;
    lane.resync();
    await until(() => resynced.length === 1 && units.slice(before).some((u) => u.discontinuity));
    lane.stop();
    expect(resynced[0]!.parts).toBeGreaterThan(250);
    // 1 ms parts summed in floating point (1136.0000000000002 is 1136 parts).
    expect(resynced[0]!.ms).toBeCloseTo(resynced[0]!.parts, 6);
    // The first unit after the jump restarts the timeline (no gap of skipped parts to conceal or count).
    const jumped = units.slice(before).find((u) => u.discontinuity);
    expect(jumped).toBeDefined();
    expect(lost).toBe(0);
    // Catch-up: behind the edge, the lane asks for what exists (more than K = 5) per request.
    expect(edge.requests.some((r) => /parts=(\d{2,})/.test(r) && Number(/parts=(\d+)/.exec(r)![1]) > 50)).toBe(true);
  });
});

describe('LL-HLS lane: catch-up K refused', () => {
  it('lowers a catch-up K the edge refuses (400) and stays on tail batches', async () => {
    const edge = new LiveEdge('e1.test', { delayMs: 5, msPerPart: 3, maxParts: 40 });
    let delivered = 0;
    const failures: unknown[] = [];
    const sink: LaneSink = {
      units: (u) => void (delivered += u.length),
      lost: () => undefined,
      arrival: () => undefined,
      failure: (f) => void failures.push(f),
    };
    const lane = new HlsLane({ url: 'https://e1.test/live/3001/stream.m3u8', sessionId: 's', hints, fetch: edge.fetch, sink, startBehindMs: 20, batchMs: 5, mode: 'auto', behindProbeMs: 100 });
    await lane.start();
    await until(() => delivered > 300 && edge.requests.some((r) => /parts=(\d+)/.test(r) && Number(/parts=(\d+)/.exec(r)![1]) > 40));
    await until(() => edge.requests.filter((r) => r.includes('/tail')).length > 20);
    lane.stop();
    expect(lane.mode).toBe('tail');
    expect(failures).toEqual([]);
    expect(edge.requests.some((r) => /part\d+\./.test(r))).toBe(false);
    // After the first refusal K stays at or under what the edge took.
    const tails = edge.requests.filter((r) => r.includes('/tail')).map((r) => Number(/parts=(\d+)/.exec(r)![1]));
    const refused = tails.findIndex((k) => k > 40);
    expect(tails.slice(refused + 2).every((k) => k <= 50)).toBe(true);
  });
});

function liveSetup(edgeOpts: ConstructorParameters<typeof LiveEdge>[1], clock = true) {
  const live = new LiveEdge('e1.test', edgeOpts);
  // Without server_time_ms the clock is not corrected and only the lane's (clock-free) measure can trigger.
  const api = new FakeApi({ edges: [new FakeEdge('e1.test')], ...(clock ? { serverTimeMs: () => Date.now() } : {}) });
  const fetchImpl: typeof fetch = (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    return url.host === 'e1.test' ? live.fetch(input, init) : api.fetch(input, init);
  };
  return { live, api, fetch: fetchImpl };
}

describe('listener resync to live', () => {
  it('jumps back to the live edge when it falls behind, counts the skip, and keeps the lag bounded', async () => {
    const { live, fetch } = liveSetup({ delayMs: 5, msPerPart: 3 }, false);
    audio = new FakeAudio();
    audio.install();
    const listener = await connect('https://api.test', 'tok', { fetch, AudioContext: audio.AudioContext, hlsBatchMs: 5, beacon: false, resyncBehindMs: 300, maxTargetMs: 100 });
    const events: ResyncEvent[] = [];
    listener.on('resync', (e) => events.push(e));
    await listener.play();
    // (the playout target is capped so the bound stays 300 ms: underruns on this link would raise it)
    await until(() => events.length >= 2, 8000);
    const s = listener.stats();
    await listener.stop();
    expect(events[0]).toMatchObject({ reason: 'behind', resyncs: 1 });
    expect(events[0]!.behind_ms).toBeGreaterThan(300);
    expect(events[0]!.dropped_ms).toBeGreaterThan(200);
    expect(events.every((e) => e.reason === 'behind')).toBe(true);
    expect(s.resyncs).toBeGreaterThanOrEqual(2);
    expect(s.dropped_ms).toBeGreaterThanOrEqual(events[0]!.dropped_ms + events[1]!.dropped_ms);
    // Skipped on purpose is not lost.
    expect(s.lost_parts).toBe(0);
    // The reader never got far behind: the bound plus the probe and a request or two, not seconds.
    expect(Math.max(...live.lags)).toBeLessThan(1200);
  }, 15_000);

  it('with resync off, the same listener falls further and further behind', async () => {
    const { live, fetch } = liveSetup({ delayMs: 5, msPerPart: 3 });
    audio = new FakeAudio();
    audio.install();
    const listener = await connect('https://api.test', 'tok', { fetch, AudioContext: audio.AudioContext, hlsBatchMs: 5, beacon: false, resyncBehindMs: 0 });
    const events: ResyncEvent[] = [];
    listener.on('resync', (e) => events.push(e));
    await listener.play();
    await until(() => live.lags.some((l) => l > 1200), 8000);
    await listener.stop();
    expect(events).toEqual([]);
    expect(listener.stats().resyncs).toBe(0);
  }, 15_000);

  it('a lane that keeps up never resyncs', async () => {
    const { fetch } = liveSetup({ delayMs: 2 });
    audio = new FakeAudio();
    audio.install();
    const listener = await connect('https://api.test', 'tok', { fetch, AudioContext: audio.AudioContext, hlsBatchMs: 5, beacon: false, resyncBehindMs: 300 });
    const events: ResyncEvent[] = [];
    listener.on('resync', (e) => events.push(e));
    await listener.play();
    await until(() => listener.stats().received_parts > 800, 5000);
    await listener.stop();
    expect(events.filter((e) => e.reason === 'behind')).toEqual([]);
  }, 10_000);

  it('a wrong clock (latency looks 5 s but the lane is live) resyncs twice, skips nothing, then stops trusting the clock', async () => {
    const live = new LiveEdge('e1.test', { delayMs: 2 });
    const api = new FakeApi({ edges: [new FakeEdge('e1.test')], serverTimeMs: () => Date.now() + 5000 });
    const fetchImpl: typeof fetch = (input, init) => (new URL(String(input)).host === 'e1.test' ? live.fetch(input, init) : api.fetch(input, init));
    audio = new FakeAudio();
    audio.install();
    const listener = await connect('https://api.test', 'tok', { fetch: fetchImpl, AudioContext: audio.AudioContext, hlsBatchMs: 5, beacon: false, resyncBehindMs: 300, maxTargetMs: 100 });
    const events: ResyncEvent[] = [];
    listener.on('resync', (e) => events.push(e));
    await listener.play();
    await until(() => events.length >= 2, 8000);
    await new Promise((r) => setTimeout(r, 2500));
    await listener.stop();
    const latency = events.filter((e) => e.reason === 'latency');
    expect(latency).toHaveLength(2);
    expect(latency.every((e) => e.dropped_ms < 60)).toBe(true);
  }, 15_000);
});
