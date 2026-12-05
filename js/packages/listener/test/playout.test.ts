import { describe, expect, it } from 'vitest';
import vm from 'node:vm';
import { PlanarRing, PlayoutController, TimeMarks } from '../src/audio/ring';
import { workletSource } from '../src/audio/worklet';

const ramp = (from: number, n: number) => Float32Array.from({ length: n }, (_, i) => from + i);

describe('PlanarRing', () => {
  it('writes and reads across the wrap', () => {
    const ring = new PlanarRing(2, 8);
    expect(ring.write([ramp(0, 6), ramp(100, 6)])).toBe(6);
    const out = [new Float32Array(4), new Float32Array(4)];
    expect(ring.readInto(out, 4)).toBe(4);
    expect(ring.write([ramp(6, 5), ramp(106, 5)])).toBe(5);
    expect(ring.size).toBe(7);
    const all = [new Float32Array(7), new Float32Array(7)];
    ring.readInto(all, 7);
    expect(Array.from(all[0]!)).toEqual([4, 5, 6, 7, 8, 9, 10]);
    expect(Array.from(all[1]!)).toEqual([104, 105, 106, 107, 108, 109, 110]);
  });

  it('refuses what does not fit and fills mono into every channel', () => {
    const ring = new PlanarRing(2, 4);
    expect(ring.write([ramp(0, 6)])).toBe(4);
    const out = [new Float32Array(4), new Float32Array(4)];
    ring.readInto(out, 4);
    expect(Array.from(out[1]!)).toEqual([0, 1, 2, 3]);
  });

  it('skips, writes silence and clears', () => {
    const ring = new PlanarRing(1, 16);
    ring.write([ramp(1, 4)]);
    ring.writeSilence(2);
    expect(ring.skip(3)).toBe(3);
    const out = [new Float32Array(3)];
    ring.readInto(out, 3);
    expect(Array.from(out[0]!)).toEqual([4, 0, 0]);
    ring.write([ramp(0, 3)]);
    ring.clear();
    expect(ring.size).toBe(0);
  });
});

describe('PlayoutController', () => {
  it('buffers to the target, plays, and counts an underrun when the ring runs dry', () => {
    const ring = new PlanarRing(1, 1024);
    const ctl = new PlayoutController(256, 512);
    const out = [new Float32Array(128)];
    ring.write([ramp(1, 200)]);
    expect(ctl.render(ring, out, 128)).toBe(0); // 200 < 256: still buffering
    expect(ctl.state).toBe('buffering');
    ring.write([ramp(201, 100)]);
    expect(ctl.render(ring, out, 128)).toBe(128);
    expect(ctl.state).toBe('playing');
    expect(ctl.firstAudioAt).toBe(0);
    ctl.render(ring, out, 128); // 172 left -> 44
    expect(ctl.render(ring, out, 128)).toBe(44);
    expect(ctl.underruns).toBe(1);
    expect(ctl.state).toBe('buffering');
    expect(out[0]![100]).toBe(0);
  });

  it('counts stall time only after audio started: the gap and the rebuffer, not the startup fill', () => {
    const ring = new PlanarRing(1, 1024);
    const ctl = new PlayoutController(256, 512);
    const out = [new Float32Array(128)];
    ctl.render(ring, out, 128); // startup: silent, not a stall
    ctl.render(ring, out, 128);
    expect(ctl.silentFrames).toBe(256);
    expect(ctl.stallFrames).toBe(0);
    ring.write([ramp(1, 300)]);
    ctl.render(ring, out, 128); // plays 128, 172 left
    ctl.render(ring, out, 128); // 44 left
    expect(ctl.render(ring, out, 128)).toBe(44); // underrun: 84 frames of gap
    expect(ctl.underruns).toBe(1);
    expect(ctl.stallFrames).toBe(84);
    ctl.render(ring, out, 128); // rebuffering: a whole quantum of silence
    ctl.render(ring, out, 128);
    expect(ctl.stallFrames).toBe(84 + 256);
    ring.write([ramp(1, 300)]);
    expect(ctl.render(ring, out, 128)).toBe(128); // back to playing; no more stall
    expect(ctl.stallFrames).toBe(84 + 256);
  });

  it('skips back to the target when the buffer grows past target + slack', () => {
    const ring = new PlanarRing(1, 4096);
    const ctl = new PlayoutController(256, 256);
    ring.write([ramp(0, 2000)]);
    const out = [new Float32Array(128)];
    ctl.render(ring, out, 128);
    expect(ctl.droppedFrames).toBe(2000 - 256);
    expect(ring.size).toBe(256 - 128);
  });

  it('trims margin parked above half the target for a whole window (start backlog), and only then', () => {
    // target 40, slack 40 (no hard skip), window 400 frames, quantum 10.
    const ctl = new PlayoutController(40, 40, 400);
    const ring = new PlanarRing(1, 1000);
    const out = [new Float32Array(10)];
    ring.write([new Float32Array(75)]);
    // Keep the level near 75 for a window: write what is read.
    for (let i = 0; i < 40; i += 1) {
      ctl.render(ring, out, 10);
      ring.write([new Float32Array(10)]);
    }
    // Lowest level over the window was ~65; trimmed down to target/2 = 20.
    expect(ctl.trimmedFrames).toBeGreaterThanOrEqual(40);
    expect(ring.size).toBeLessThanOrEqual(35);
    expect(ctl.underruns).toBe(0);
    const trimmed = ctl.trimmedFrames;
    // A level that dips to target/2 within the window is left alone.
    for (let i = 0; i < 40; i += 1) {
      ctl.render(ring, out, 10);
      ring.write([new Float32Array(10)]);
    }
    expect(ctl.trimmedFrames).toBe(trimmed);
  });

  it('outputs silence when idle', () => {
    const ring = new PlanarRing(1, 64);
    ring.write([ramp(1, 64)]);
    const ctl = new PlayoutController(0, 0);
    ctl.state = 'idle';
    const out = [new Float32Array(8).fill(9)];
    expect(ctl.render(ring, out, 8)).toBe(0);
    expect(Array.from(out[0]!)).toEqual(new Array(8).fill(0));
  });
});

describe('TimeMarks', () => {
  it('interpolates the publisher time of the frame being played', () => {
    const marks = new TimeMarks(48000);
    marks.mark(0, 1000);
    marks.mark(48, 1001);
    expect(marks.timeAt(24)).toBe(1000.5);
    expect(marks.timeAt(96)).toBe(1002);
  });
});

describe('the worklet module', () => {
  it('evaluates in a worklet-like scope and plays what it is sent', () => {
    let Processor: (new (o: unknown) => { port: { onmessage: (e: { data: unknown }) => void; postMessage: (m: unknown) => void }; process: (i: unknown, o: Float32Array[][]) => boolean }) | undefined;
    const posted: { t: string }[] = [];
    class AudioWorkletProcessor {
      port = { onmessage: (_: { data: unknown }) => undefined as void, postMessage: (m: { t: string }) => posted.push(m) };
    }
    const scope = {
      AudioWorkletProcessor,
      sampleRate: 48000,
      currentTime: 0,
      Date,
      registerProcessor: (_name: string, cls: typeof Processor) => {
        Processor = cls;
      },
    };
    vm.runInNewContext(workletSource(), scope);
    expect(Processor).toBeDefined();
    const p = new Processor!({ processorOptions: { channels: 2, capacityFrames: 4800, targetFrames: 128, slackFrames: 960 } });
    p.port.onmessage({ data: { t: 'push', ch: [ramp(1, 256), ramp(1, 256)], pub: 5000 } });
    const out = [[new Float32Array(128), new Float32Array(128)]];
    p.process([], out);
    expect(out[0]![0]![0]).toBe(1);
    expect(posted.some((m) => m.t === 'started')).toBe(true);
    const stats = posted.find((m) => m.t === 'stats') as { playingPubMs?: number; buffered: number } | undefined;
    expect(stats?.buffered).toBe(128);
    expect(stats?.playingPubMs).toBeCloseTo(5000 + (128 * 1000) / 48000, 6);
  });
});
