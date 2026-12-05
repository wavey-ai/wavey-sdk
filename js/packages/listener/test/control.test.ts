import { describe, expect, it } from 'vitest';
import { listenerStatsProblems } from '@wavey/protocol';
import { AdaptiveTarget } from '../src/audio/adaptive';
import { Sequencer } from '../src/media/sequencer';
import { Counters, LatencyWindow, buildStats, clockOffsetMs, estimateLatencyMs, median, percentileOf, toBeaconSample } from '../src/stats';
import { chooseLane } from '../src/lane-select';

describe('adaptive target', () => {
  it('raises after an underrun, once per cooldown', () => {
    const a = new AdaptiveTarget({ initialMs: 40, minMs: 10, maxMs: 500 }, 0);
    expect(a.underrun(1000)?.toMs).toBe(50);
    expect(a.underrun(1500)).toBeUndefined();
    expect(a.underrun(4000)?.toMs).toBe(62.5);
  });

  it('lowers after a clean window, not below the jitter floor', () => {
    const a = new AdaptiveTarget({ initialMs: 100, minMs: 10, maxMs: 500 }, 0);
    for (let i = 0; i < 40; i += 1) a.observeArrivalGap(20, i);
    expect(a.jitterFloorMs()).toBe(23);
    expect(a.tick(29_000)).toBeUndefined();
    expect(a.tick(30_001)?.toMs).toBe(90);
    let t = 30_001;
    for (let i = 0; i < 20; i += 1) a.tick((t += 30_001));
    expect(a.targetMs).toBe(23);
  });

  it('jumps up to the jitter floor when delivery is burstier than the target', () => {
    const a = new AdaptiveTarget({ initialMs: 10, minMs: 5, maxMs: 500 }, 0);
    let change;
    for (let i = 0; i < 25; i += 1) change = a.observeArrivalGap(40, i) ?? change;
    expect(change?.reason).toBe('jitter');
    expect(a.targetMs).toBe(43);
  });

  it('stays inside min and max', () => {
    const a = new AdaptiveTarget({ initialMs: 1000, minMs: 10, maxMs: 100 }, 0);
    expect(a.targetMs).toBe(100);
    expect(a.underrun(10_000)).toBeUndefined();
  });
});

describe('sequencer', () => {
  it('plays in order, drops duplicates, reports gaps', () => {
    const s = new Sequencer({ sampleRate: 48000 });
    expect(s.accept({ ptsSamples: 0, frames: 48 })).toMatchObject({ play: true, gapSamples: 0 });
    expect(s.accept({ ptsSamples: 48, frames: 48 })).toMatchObject({ play: true, gapSamples: 0 });
    expect(s.accept({ ptsSamples: 48, frames: 48 })).toEqual({ play: false, reason: 'duplicate' });
    expect(s.accept({ ptsSamples: 192, frames: 48 })).toEqual({ play: true, gapSamples: 96, lostSamples: 96, restart: false });
    expect(s.duplicates).toBe(1);
    expect(s.lostSamples).toBe(96);
  });

  it('does not conceal an outage longer than the limit', () => {
    const s = new Sequencer({ sampleRate: 48000, maxConcealSamples: 960 });
    s.accept({ ptsSamples: 0, frames: 48 });
    expect(s.accept({ ptsSamples: 48 + 48000, frames: 48 })).toMatchObject({ gapSamples: 0, lostSamples: 48000 });
  });

  it('treats a discontinuity or a large step back as a restart', () => {
    const s = new Sequencer({ sampleRate: 48000 });
    s.accept({ ptsSamples: 10_000_000, frames: 48 });
    expect(s.accept({ ptsSamples: 0, frames: 48 })).toMatchObject({ play: true, restart: true });
    expect(s.accept({ ptsSamples: 48, frames: 48, discontinuity: true })).toMatchObject({ play: true, restart: true });
  });

  it('plays units without a timeline in arrival order', () => {
    const s = new Sequencer();
    expect(s.accept({ frames: 48 })).toMatchObject({ play: true });
  });
});

describe('stats math', () => {
  it('estimates the clock offset from a round trip', () => {
    expect(clockOffsetMs(10_050, 1000, 1100)).toBe(10_050 + 10 - 1100);
    expect(clockOffsetMs(10_050, 1000, 1012)).toBe(10_050 + 6 - 1012);
  });

  it('takes the server stamp as near the end of a slow round trip (Worker clock), within the bounds', () => {
    // Synced clocks, 300 ms request, stamp 10 ms before the answer arrives: the midpoint would say +140.
    const off = clockOffsetMs(1290, 1000, 1300);
    expect(Math.abs(off)).toBeLessThanOrEqual(10);
    expect(off).toBeGreaterThanOrEqual(1290 - 1300);
    expect(off).toBeLessThanOrEqual(1290 - 1000);
  });

  it('estimates publisher-to-speaker latency', () => {
    expect(estimateLatencyMs({ wallMs: 2000, clockOffsetMs: -30, outputLatencyMs: 12, playingPubMs: 1900 })).toBe(82);
  });

  it('keeps a sliding latency window', () => {
    const w = new LatencyWindow(1000);
    w.add(10, 0);
    w.add(30, 500);
    w.add(20, 900);
    expect(w.median(900)).toBe(20);
    expect(w.median(1600)).toBe(20);
    expect(w.p95(1600)).toBe(20);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(percentileOf([1, 2, 3, 4, 100], 0.95)).toBe(100);
  });

  it('builds beacon samples the protocol accepts', () => {
    const c = new Counters();
    c.receivedParts = 1000;
    c.lostParts = 2;
    c.droppedFrames = 480;
    c.underruns = 3;
    c.stallFrames = 5760;
    const view = buildStats(
      { sessionId: 'ses_1', lane: 'hls', edge: 'ntsm-x-e1', region: 'us-east', playing: true, targetMs: 40, bufferMs: 38.26, latencyMs: 61.04, firstAudioMs: 250, clockOffsetMs: -3, clockCorrected: true, codec: 'pcm' },
      c,
      48000,
      1_795_521_600_000,
    );
    expect(view).toMatchObject({ latency_ms: 61, buffer_ms: 38.3, dropped_ms: 10, received_parts: 1000, lost_parts: 2 });
    const sample = toBeaconSample(view);
    expect(listenerStatsProblems(sample)).toEqual([]);
    expect(sample).toMatchObject({ underruns: 3, stall_ms: 120 });
    expect(Object.keys(sample)).not.toContain('target_ms');
  });
});

describe('lane choice', () => {
  const both = { lanes: { wt: { url: 'https://e/wt' }, hls: { url: 'https://e/live/1/stream.m3u8' } } };
  const ok = { ok: true as const, via: 'webcodecs' as const };

  it('auto takes LL-HLS when the page cannot repair WebTransport loss', () => {
    const c = chooseLane({ preference: 'auto', edge: both, hasWebTransport: true, decoder: ok, hasFec: false, allowUnrepairedWebTransport: false });
    expect(c).toMatchObject({ ok: true, lane: 'hls' });
  });

  it('auto takes WebTransport with a RaptorQ decoder, or when unrepaired loss is accepted', () => {
    expect(chooseLane({ preference: 'auto', edge: both, hasWebTransport: true, decoder: ok, hasFec: true, allowUnrepairedWebTransport: false })).toMatchObject({ lane: 'webtransport' });
    expect(chooseLane({ preference: 'auto', edge: both, hasWebTransport: true, decoder: ok, hasFec: false, allowUnrepairedWebTransport: true })).toMatchObject({ lane: 'webtransport' });
  });

  it('falls back from a requested WebTransport lane the browser lacks', () => {
    const c = chooseLane({ preference: 'webtransport', edge: both, hasWebTransport: false, decoder: ok, hasFec: true, allowUnrepairedWebTransport: false });
    expect(c).toMatchObject({ ok: true, lane: 'hls' });
    if (c.ok) expect(c.reason).toMatch(/no WebTransport/);
  });

  it('fails clearly when the codec has no decoder', () => {
    const c = chooseLane({ preference: 'auto', edge: both, hasWebTransport: true, decoder: { ok: false, reason: 'Opus Custom needs WASM' }, hasFec: true, allowUnrepairedWebTransport: true });
    expect(c).toEqual({ ok: false, code: 'decoder_unavailable', reason: 'Opus Custom needs WASM' });
  });

  it('fails when no lane is playable', () => {
    const c = chooseLane({ preference: 'auto', edge: { lanes: { wt: { url: 'x' } } }, hasWebTransport: false, decoder: ok, hasFec: false, allowUnrepairedWebTransport: false });
    expect(c).toMatchObject({ ok: false, code: 'unsupported' });
  });
});
