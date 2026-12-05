import { describe, expect, it } from 'vitest';
import { decodePcm, deinterleaveInt16 } from '../src/media/pcm';
import { s24le } from './helpers/media';

describe('PCM decoding', () => {
  it('decodes interleaved S24LE to planar float', () => {
    const data = s24le(4, 2, (f, c) => (c === 0 ? 0.5 : -0.25) * (f + 1) * 0.25);
    const [l, r] = decodePcm(data, { float: false, bits: 24, bigEndian: false }, 2);
    expect(Array.from(l!)).toEqual([0.125, 0.25, 0.375, 0.5].map((v) => Math.round(v * 0x7fffff) / 0x800000));
    expect(r![3]).toBeCloseTo(-0.25, 5);
  });

  it('decodes S16 big endian and F32 little endian', () => {
    const s16 = new Uint8Array([0x40, 0x00, 0xc0, 0x00]);
    expect(Array.from(decodePcm(s16, { float: false, bits: 16, bigEndian: true }, 1)[0]!)).toEqual([0.5, -0.5]);
    const f32 = new Uint8Array(8);
    new DataView(f32.buffer).setFloat32(0, 0.75, true);
    new DataView(f32.buffer).setFloat32(4, -1, true);
    expect(Array.from(decodePcm(f32, { float: true, bits: 32, bigEndian: false }, 2).map((c) => c[0]))).toEqual([0.75, -1]);
  });

  it('refuses partial frames', () => {
    expect(() => decodePcm(new Uint8Array(5), { float: false, bits: 24, bigEndian: false }, 2)).toThrow();
  });

  it('deinterleaves Int16 decoder output', () => {
    const [l, r] = deinterleaveInt16(new Int16Array([16384, -16384, 8192, -8192]), 2, 2);
    expect(Array.from(l!)).toEqual([0.5, 0.25]);
    expect(Array.from(r!)).toEqual([-0.5, -0.25]);
  });
});
