import { afterEach, describe, expect, it } from 'vitest';
import { connect, type ListenerState, type MoveEvent } from '../src/index';
import { ListenerError } from '../src/errors';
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

describe('connect() and play() end to end (fake API, edge and Web Audio)', () => {
  it('plays a PCM stream over LL-HLS, reports stats and beacons, and stops cleanly', async () => {
    const api = new FakeApi({ edges: [new FakeEdge('e1.test')], serverTimeMs: () => Date.now() });
    audio = new FakeAudio();
    audio.install();
    const listener = await connect('https://api.test', 'tok', { fetch: api.fetch, AudioContext: audio.AudioContext, hlsBatchMs: 5 });
    expect(listener.lane).toBe('hls');
    expect(listener.laneChoice).toMatch(/auto/);
    const states: ListenerState[] = [];
    listener.on('state', (e) => states.push(e.state));
    await listener.play();
    await until(() => listener.state === 'playing');
    await until(() => audio!.rendered.some((v) => v > 0.01));
    expect(states.slice(0, 3)).toEqual(['connecting', 'buffering', 'playing']);
    await until(() => listener.stats().latency_ms !== undefined);
    const s = listener.stats();
    expect(s).toMatchObject({ lane: 'hls', edge: 'ntsm-wvtest-e1', region: 'us-east', codec: 'pcm', decoder: 'js', clock_corrected: true });
    expect(s.received_parts).toBeGreaterThan(10);
    expect(s.first_audio_ms).toBeGreaterThan(0);
    expect(s.buffer_ms).toBeGreaterThanOrEqual(0);
    await listener.stop();
    expect(listener.state).toBe('stopped');
    // stop() sends the last beacon (no sendBeacon in Node: fetch keepalive).
    await until(() => api.stats.some((b) => b.ended === true));
    const last = api.stats.find((b) => b.ended)!;
    expect(last).toMatchObject({ session_id: 'ses_test', stats_key: 'sk_test' });
    expect(last.samples.at(-1)?.playing).toBe(false);
  });

  it('refuses a 1 ms Opus Custom stream without the WASM decoder, saying what is missing', async () => {
    const api = new FakeApi({ edges: [new FakeEdge('e1.test')], codec: 'opus-custom' });
    const error = await connect('https://api.test', 'tok', { fetch: api.fetch }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ListenerError);
    expect(error).toMatchObject({ code: 'decoder_unavailable' });
    expect((error as Error).message).toMatch(/Opus Custom/);
  });

  it('moves edge make-before-break when its edge drains', async () => {
    const e1 = new FakeEdge('e1.test', { redirectTo: 'e2.test' });
    const e2 = new FakeEdge('e2.test');
    const api = new FakeApi({ edges: [e1, e2] });
    audio = new FakeAudio();
    audio.install();
    const listener = await connect('https://api.test', 'tok', { fetch: api.fetch, AudioContext: audio.AudioContext, hlsBatchMs: 5, beacon: false });
    const moves: MoveEvent[] = [];
    listener.on('move', (m) => moves.push(m));
    await listener.play();
    await until(() => moves.length === 1);
    expect(moves[0]).toMatchObject({ from: { node: 'ntsm-wvtest-e1' }, to: { node: 'ntsm-wvtest-e2' }, lane: 'hls', reason: 'drain', seamless: true });
    expect(listener.edge?.node).toBe('ntsm-wvtest-e2');
    await until(() => e2.requests.filter((r) => r.includes('/tail')).length > 5);
    const before = e1.requests.length;
    await new Promise((r) => setTimeout(r, 50));
    expect(e1.requests.length).toBe(before); // the old edge is no longer read
    expect(listener.stats().moves).toBe(1);
    await listener.stop();
  });

  it('fails over to the next edge when the first cannot serve', async () => {
    const e1 = new FakeEdge('e1.test', { status: 503 });
    const e2 = new FakeEdge('e2.test');
    const api = new FakeApi({ edges: [e1, e2] });
    audio = new FakeAudio();
    audio.install();
    const errors: ListenerError[] = [];
    const listener = await connect('https://api.test', 'tok', { fetch: api.fetch, AudioContext: audio.AudioContext, beacon: false });
    listener.on('error', (e) => errors.push(e));
    await listener.play();
    await until(() => listener.state === 'playing');
    expect(listener.edge?.node).toBe('ntsm-wvtest-e2');
    expect(errors[0]?.message).toMatch(/e1.*503/);
    await listener.stop();
  });

  it('fails with no_edges when every edge refuses', async () => {
    const api = new FakeApi({ edges: [new FakeEdge('e1.test', { status: 503 }), new FakeEdge('e2.test', { status: 429 })] });
    audio = new FakeAudio();
    audio.install();
    const listener = await connect('https://api.test', 'tok', { fetch: api.fetch, AudioContext: audio.AudioContext, beacon: false });
    const errors: ListenerError[] = [];
    listener.on('error', (e) => errors.push(e));
    await expect(listener.play()).rejects.toMatchObject({ code: 'no_edges' });
    expect(listener.state).toBe('failed');
    expect(errors.at(-1)?.code).toBe('no_edges');
  });

  it('keeps moving through a rolling restart: drained edges come back after edgeRetryAfterMs', async () => {
    // Found live on wvdwzm07ap (25 Nov): after two moves both earlier edges stayed excluded,
    // and the third drain ended in no_edges although they were serving again.
    const edges = [new FakeEdge('e1.test'), new FakeEdge('e2.test'), new FakeEdge('e3.test')];
    const api = new FakeApi({ edges });
    audio = new FakeAudio();
    audio.install();
    const listener = await connect('https://api.test', 'tok', { fetch: api.fetch, AudioContext: audio.AudioContext, hlsBatchMs: 5, beacon: false, edgeRetryAfterMs: 150 });
    const moves: MoveEvent[] = [];
    listener.on('move', (m) => moves.push(m));
    const errors: ListenerError[] = [];
    listener.on('error', (e) => errors.push(e));
    await listener.play();
    await until(() => listener.state === 'playing');
    for (let round = 1; round <= 4; round++) {
      const node = listener.edge?.node ?? '';
      const edge = edges.find((e) => node.endsWith(e.host.split('.')[0] as string)) as FakeEdge;
      edge.o.redirectTo = `${edge.host}.restarting`; // drain
      await until(() => moves.length === round, 5000);
      edge.o.redirectTo = undefined; // restarted, serving again
      await new Promise((r) => setTimeout(r, 200));
    }
    await until(() => listener.state === 'playing');
    expect(errors.filter((e) => e.code === 'no_edges')).toEqual([]);
    expect(new Set(moves.map((m) => m.to.node)).size).toBeGreaterThanOrEqual(2);
    await listener.stop();
  });

  it('moves off a draining edge once a left-out edge may be tried again', async () => {
    const e1 = new FakeEdge('e1.test');
    const e2 = new FakeEdge('e2.test');
    const api = new FakeApi({ edges: [e1, e2] });
    audio = new FakeAudio();
    audio.install();
    const listener = await connect('https://api.test', 'tok', { fetch: api.fetch, AudioContext: audio.AudioContext, hlsBatchMs: 5, beacon: false, edgeRetryAfterMs: 150 });
    const moves: MoveEvent[] = [];
    listener.on('move', (m) => moves.push(m));
    await listener.play();
    await until(() => listener.state === 'playing');
    e1.o.redirectTo = 'e1.restarting';
    await until(() => moves.length === 1);
    // e2 drains right away while e1 is still left out: the listener stays on e2 ...
    e2.o.redirectTo = 'e2.restarting';
    e1.o.redirectTo = undefined;
    await new Promise((r) => setTimeout(r, 50));
    expect(listener.edge?.node).toBe('ntsm-wvtest-e2');
    // ... and moves back to e1 once it may be tried again.
    await until(() => moves.length === 2, 8000);
    expect(listener.edge?.node).toBe('ntsm-wvtest-e1');
    await listener.stop();
  });

  it('stays on a draining edge when no other edge can take the listener', async () => {
    const api = new FakeApi({ edges: [new FakeEdge('e1.test', { redirectTo: 'e1b.test' })] });
    audio = new FakeAudio();
    audio.install();
    const listener = await connect('https://api.test', 'tok', { fetch: api.fetch, AudioContext: audio.AudioContext, beacon: false });
    const states: string[] = [];
    listener.on('state', (e) => states.push(`${e.state}${e.reason ? `: ${e.reason}` : ''}`));
    await listener.play();
    await until(() => states.some((s) => s.includes('staying on ntsm-wvtest-e1')));
    await until(() => listener.state === 'playing');
    expect(listener.edge?.node).toBe('ntsm-wvtest-e1');
    await listener.stop();
  });
});
