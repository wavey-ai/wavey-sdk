import { describe, expect, it } from 'vitest';
import { readWav, wavToS24le } from '../src';

function wav(opts: { rate?: number; channels?: number; bits?: number; tag?: number; samples: number[] }): Buffer {
  const { rate = 48000, channels = 2, bits = 16, tag = 1, samples } = opts;
  const bytes = bits / 8;
  const data = Buffer.alloc(samples.length * bytes);
  samples.forEach((s, i) => {
    if (tag === 3) data.writeFloatLE(s, i * 4);
    else if (bits === 16) data.writeInt16LE(s, i * 2);
    else if (bits === 24) data.writeIntLE(s, i * 3, 3);
    else if (bits === 8) data.writeUInt8(s + 128, i);
    else data.writeInt32LE(s, i * 4);
  });
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(tag, 0);
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(rate, 4);
  fmt.writeUInt32LE(rate * channels * bytes, 8);
  fmt.writeUInt16LE(channels * bytes, 12);
  fmt.writeUInt16LE(bits, 14);
  const list = Buffer.concat([Buffer.from('LIST'), Buffer.from([3, 0, 0, 0]), Buffer.from('abc'), Buffer.from([0])]);
  const body = Buffer.concat([
    Buffer.from('WAVE'),
    Buffer.from('fmt '), u32(16), fmt,
    list,
    Buffer.from('data'), u32(data.length), data,
  ]);
  return Buffer.concat([Buffer.from('RIFF'), u32(body.length), body]);
}
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const s24 = (pcm: Buffer) => Array.from({ length: pcm.length / 3 }, (_, i) => pcm.readIntLE(i * 3, 3));

describe('wavToS24le', () => {
  it('converts 16-bit (skipping odd-sized chunks)', () => {
    const { info, pcm } = wavToS24le(wav({ samples: [1, -1, 32767, -32768] }));
    expect(info).toMatchObject({ channels: 2, frames: 2, bitsPerSample: 16 });
    expect(s24(pcm)).toEqual([256, -256, 32767 * 256, -32768 * 256]);
  });

  it('keeps 24-bit, shifts 32-bit and scales float', () => {
    expect(s24(wavToS24le(wav({ bits: 24, samples: [8388607, -8388608] })).pcm)).toEqual([8388607, -8388608]);
    expect(s24(wavToS24le(wav({ bits: 32, samples: [256, -512] })).pcm)).toEqual([1, -2]);
    expect(s24(wavToS24le(wav({ bits: 32, tag: 3, samples: [1, -1, 0, 2] })).pcm)).toEqual([8388607, -8388607, 0, 8388607]);
  });

  it('refuses other rates, encodings and non-WAV input', () => {
    expect(() => wavToS24le(wav({ rate: 44100, samples: [0, 0] }))).toThrow(/48000/);
    expect(() => wavToS24le(wav({ bits: 8, samples: [0, 0] }))).toThrow(/unsupported/);
    expect(() => readWav(Buffer.from('not a wav file'))).toThrow(/RIFF/);
  });
});
