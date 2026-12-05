import { describe, expect, it } from 'vitest';
import { demuxFragments, fragmentUnits, opusHeadFromDops, parseInit } from '../src/media/mp4';
import { audioSampleEntry, box, bytes, concat, fragment, initSegment, s24le, u16, u32 } from './helpers/media';

describe('fMP4 audio', () => {
  it('reads an ipcm init (S24 little endian, as the contributor boxes PCM)', () => {
    const entry = audioSampleEntry('ipcm', 2, 24, 48000, box('pcmC', bytes(0, 0, 0, 0), bytes(1, 24)));
    const init = parseInit(initSegment(entry));
    expect(init).toMatchObject({ codec: 'pcm', channels: 2, sampleRate: 48000, timescale: 48000, pcm: { float: false, bits: 24, bigEndian: false } });
  });

  it('reads a fLaC init into a WebCodecs description', () => {
    const streaminfo = concat(bytes(0x80, 0, 0, 34), new Uint8Array(34));
    const entry = audioSampleEntry('fLaC', 2, 24, 48000, box('dfLa', bytes(0, 0, 0, 0), streaminfo));
    const init = parseInit(initSegment(entry));
    expect(init.codec).toBe('flac');
    if (init.codec !== 'flac') return;
    expect(new TextDecoder().decode(init.description.subarray(0, 4))).toBe('fLaC');
    expect(init.description.length).toBe(4 + 38);
  });

  it('turns dOps into an OpusHead', () => {
    const dops = concat(bytes(0, 2), u16(312), u32(48000), u16(0), bytes(0));
    const { description, preSkip } = opusHeadFromDops(dops);
    expect(new TextDecoder().decode(description.subarray(0, 8))).toBe('OpusHead');
    expect(description[9]).toBe(2);
    expect(new DataView(description.buffer).getUint16(10, true)).toBe(312);
    expect(preSkip).toBe(312);
    const init = parseInit(initSegment(audioSampleEntry('Opus', 2, 16, 48000, box('dOps', dops))));
    expect(init.codec).toBe('opus');
  });

  it('refuses a codec it cannot play', () => {
    expect(() => parseInit(initSegment(audioSampleEntry('mp4a', 2, 16, 48000)))).toThrow(/mp4a/);
  });

  it('demuxes the samples of one or more moof+mdat pairs', () => {
    const a = new Uint8Array([1, 2, 3]);
    const b = new Uint8Array([4, 5]);
    const batch = concat(fragment(960, [{ data: a, duration: 120 }, { data: b, duration: 120 }]), fragment(1200, [{ data: b, duration: 120 }]));
    const samples = demuxFragments(batch);
    expect(samples.map((s) => [s.dts, s.duration, Array.from(s.data)])).toEqual([
      [960, 120, [1, 2, 3]],
      [1080, 120, [4, 5]],
      [1200, 120, [4, 5]],
    ]);
  });

  it('makes one PCM unit per part, dated by tfdt', () => {
    const init = parseInit(initSegment(audioSampleEntry('ipcm', 2, 24, 48000, box('pcmC', bytes(0, 0, 0, 0), bytes(1, 24)))));
    const pcm = s24le(48, 2, () => 0.1);
    const units = fragmentUnits(fragment(4800, [{ data: pcm, duration: 48 }]), init);
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ codec: 'pcm', frames: 48, ptsSamples: 4800 });
  });
});
