import { describe, expect, it } from 'vitest';
import { UnitDecoder, probeDecoder, type DecodedAudio } from '../src/decode/decoder';
import { isOpusCustomFrame, wasmSupportsOpusCustom, type OpusWasmModule } from '../src/decode/opus-wasm';
import { s24le } from './helpers/media';

const stream = (codec: 'pcm' | 'opus' | 'opus-custom' | 'flac') => ({ codec, channels: 2, sample_rate: 48000, frame_us: codec === 'opus' ? 10_000 : 1000 });

function fakeAudioDecoder(supported: Record<string, boolean>) {
  return class {
    static async isConfigSupported(config: AudioDecoderConfig) {
      return { supported: supported[config.codec] ?? false, config };
    }
  } as unknown as typeof AudioDecoder;
}

/** A stand-in for the soundkit-opus WASM build: "decodes" to a constant. */
function fakeOpusWasm(custom: boolean): OpusWasmModule & { made: string[] } {
  const made: string[] = [];
  class Decoder {
    constructor(
      readonly channels: number,
      _rate: number,
      readonly frameSize: number,
    ) {
      made.push(`std:${frameSize}`);
    }
    dec_frame(_packet: Uint8Array) {
      return { output: new Int16Array(this.frameSize * this.channels).fill(8192), decodedSize: this.frameSize };
    }
  }
  const D = Decoder as unknown as OpusWasmModule['Decoder'];
  if (custom) {
    (D as { newCustom?: (c: number, f: number) => unknown }).newCustom = (channels: number, frameSize: number) => {
      made.push(`custom:${frameSize}`);
      const d = new Decoder(channels, 48000, frameSize);
      made.pop();
      return d;
    };
  }
  return { Decoder: D, made };
}

describe('decoder support', () => {
  it('plays PCM everywhere', async () => {
    expect(await probeDecoder(stream('pcm'), {})).toEqual({ ok: true, via: 'js' });
  });

  it('decodes standard Opus with WebCodecs, else with the WASM decoder', async () => {
    expect(await probeDecoder(stream('opus'), { AudioDecoder: fakeAudioDecoder({ opus: true }) })).toEqual({ ok: true, via: 'webcodecs' });
    expect(await probeDecoder(stream('opus'), { AudioDecoder: fakeAudioDecoder({}), opusWasm: fakeOpusWasm(false) })).toEqual({ ok: true, via: 'wasm' });
    expect((await probeDecoder(stream('opus'), { AudioDecoder: fakeAudioDecoder({}) })).ok).toBe(false);
  });

  it('needs a WASM build with Opus Custom for 1 ms Opus Custom', async () => {
    const none = await probeDecoder(stream('opus-custom'), { AudioDecoder: fakeAudioDecoder({ opus: true }) });
    expect(none.ok).toBe(false);
    expect(none.reason).toMatch(/opus-custom-1ms/);
    expect((await probeDecoder(stream('opus-custom'), { opusWasm: fakeOpusWasm(false) })).ok).toBe(false);
    expect(await probeDecoder(stream('opus-custom'), { opusWasm: fakeOpusWasm(true) })).toEqual({ ok: true, via: 'wasm' });
  });

  it('decodes FLAC only where WebCodecs has it', async () => {
    expect((await probeDecoder(stream('flac'), { AudioDecoder: fakeAudioDecoder({ flac: true }) })).ok).toBe(true);
    expect((await probeDecoder(stream('flac'), {})).ok).toBe(false);
  });

  it('tells Opus Custom frames from standard ones', () => {
    expect([48, 64, 72].map((f) => isOpusCustomFrame(f))).toEqual([true, true, true]);
    expect([120, 240, 480, 960].map((f) => isOpusCustomFrame(f))).toEqual([false, false, false, false]);
    expect(wasmSupportsOpusCustom(fakeOpusWasm(true))).toBe(true);
    expect(wasmSupportsOpusCustom(undefined)).toBe(false);
  });
});

describe('UnitDecoder', () => {
  it('decodes PCM synchronously and carries pts, publisher time and gaps', () => {
    const out: DecodedAudio[] = [];
    const d = new UnitDecoder({}, (a) => out.push(a), (e) => {
      throw e;
    });
    d.decode({ codec: 'pcm', pcm: { float: false, bits: 24, bigEndian: false }, sampleRate: 48000, channels: 2, frames: 48, ptsSamples: 96, publishedUnixMs: 5, data: s24le(48, 2, () => 0.5) }, 48);
    expect(out[0]).toMatchObject({ frames: 48, ptsSamples: 96, publishedUnixMs: 5, gapBeforeFrames: 48 });
    expect(out[0]?.channels[1]?.[0]).toBeCloseTo(0.5, 5);
  });

  it('decodes 1 ms Opus Custom through the WASM decoder', () => {
    const wasm = fakeOpusWasm(true);
    const out: DecodedAudio[] = [];
    const d = new UnitDecoder({ opusWasm: wasm }, (a) => out.push(a), (e) => {
      throw e;
    });
    d.decode({ codec: 'opus', sampleRate: 48000, channels: 2, frames: 48, data: new Uint8Array(40) });
    d.decode({ codec: 'opus', sampleRate: 48000, channels: 2, frames: 48, data: new Uint8Array(40) });
    expect(wasm.made).toEqual(['custom:48']);
    expect(out).toHaveLength(2);
    expect(out[0]?.channels[0]?.[0]).toBe(0.25);
  });

  it('reports encrypted units and missing decoders as errors, not silence', () => {
    const errors: string[] = [];
    const d = new UnitDecoder({}, () => undefined, (e) => errors.push(e.message));
    d.decode({ codec: 'opus', sampleRate: 48000, channels: 2, frames: 48, data: new Uint8Array(4), encrypted: true });
    d.decode({ codec: 'opus', sampleRate: 48000, channels: 2, frames: 48, data: new Uint8Array(4) });
    expect(errors[0]).toMatch(/encrypted/);
    expect(errors[1]).toMatch(/WASM/);
    expect(d.failedUnits).toBe(2);
  });
});
