// Unit decoders: PCM in JS, standard Opus and FLAC with WebCodecs, Opus
// (standard or 1 ms Custom) with the SoundKit WASM decoder when the page
// provides it. Output is planar Float32 at the unit's rate.

import type { AudioUnit } from '../media/unit';
import { decodePcm, deinterleaveInt16 } from '../media/pcm';
import { flacDescription } from '../media/flac';
import { isOpusCustomFrame, wasmSupportsOpusCustom, type OpusWasmDecoder, type OpusWasmModule } from './opus-wasm';
import type { StreamCodec } from '../media/opaque';

export interface DecodedAudio {
  channels: Float32Array[];
  frames: number;
  sampleRate: number;
  ptsSamples?: number;
  publishedUnixMs?: number;
  /** Silence to play before this audio (a gap the sequencer found), frames. */
  gapBeforeFrames?: number;
}

export interface DecoderEnv {
  opusWasm?: OpusWasmModule;
  /** WebCodecs AudioDecoder constructor (default: globalThis.AudioDecoder). */
  AudioDecoder?: typeof AudioDecoder;
  /** Description for FLAC from an fMP4 init (dfLa); otherwise one is synthesised. */
  flacDescription?: Uint8Array;
  /** Description for Opus from an fMP4 init (dOps as OpusHead). */
  opusDescription?: Uint8Array;
  /** FLAC bits per sample when no init gives it (default 24). */
  flacBits?: number;
}

export interface DecoderSupport {
  ok: boolean;
  via?: 'js' | 'webcodecs' | 'wasm';
  reason?: string;
}

function webCodecs(env: DecoderEnv): typeof AudioDecoder | undefined {
  return env.AudioDecoder ?? (globalThis as { AudioDecoder?: typeof AudioDecoder }).AudioDecoder;
}

/** Whether this page can decode a stream, and how. */
export async function probeDecoder(
  stream: { codec: StreamCodec; channels: number; sample_rate: number; frame_us: number },
  env: DecoderEnv,
): Promise<DecoderSupport> {
  const AD = webCodecs(env);
  const supported = async (config: AudioDecoderConfig) => {
    if (!AD) return false;
    try {
      return (await AD.isConfigSupported(config)).supported === true;
    } catch {
      return false;
    }
  };
  switch (stream.codec) {
    case 'pcm':
      return { ok: true, via: 'js' };
    case 'opus':
      if (await supported({ codec: 'opus', sampleRate: stream.sample_rate, numberOfChannels: stream.channels })) {
        return { ok: true, via: 'webcodecs' };
      }
      if (env.opusWasm) return { ok: true, via: 'wasm' };
      return { ok: false, reason: 'standard Opus needs WebCodecs AudioDecoder or the SoundKit Opus WASM decoder (opts.opusWasm)' };
    case 'opus-custom':
      if (wasmSupportsOpusCustom(env.opusWasm)) return { ok: true, via: 'wasm' };
      return {
        ok: false,
        reason:
          'this stream is 1 ms Opus Custom, which browsers cannot decode natively; pass opts.opusWasm, the soundkit-opus WASM module built from the opus-custom-1ms branch (Decoder.newCustom)',
      };
    case 'flac': {
      const description = env.flacDescription ?? flacDescription({ sampleRate: stream.sample_rate, channels: stream.channels, bitsPerSample: env.flacBits ?? 24 });
      if (await supported({ codec: 'flac', sampleRate: stream.sample_rate, numberOfChannels: stream.channels, description })) {
        return { ok: true, via: 'webcodecs' };
      }
      return { ok: false, reason: 'FLAC needs WebCodecs AudioDecoder with FLAC support (Chromium-based browsers)' };
    }
  }
}

type Output = (audio: DecodedAudio) => void;
type Failure = (error: Error) => void;

/**
 * Decodes units in arrival order. Output may be asynchronous (WebCodecs);
 * pts and publisher time travel with each unit.
 */
export class UnitDecoder {
  private readonly env: DecoderEnv;
  private readonly onOutput: Output;
  private readonly onError: Failure;
  private wc: AudioDecoder | undefined;
  private wcKey = '';
  private readonly wcMeta = new Map<number, { ptsSamples?: number; publishedUnixMs?: number; sampleRate: number; gapBeforeFrames: number }>();
  private gapBefore = 0;
  private wcClock = 0;
  private wasm: OpusWasmDecoder | undefined;
  private wasmKey = '';
  decodedUnits = 0;
  failedUnits = 0;

  constructor(env: DecoderEnv, onOutput: Output, onError: Failure) {
    this.env = env;
    this.onOutput = onOutput;
    this.onError = onError;
  }

  /** Decode one unit; `gapBeforeFrames` of silence go out ahead of its audio. */
  decode(unit: AudioUnit, gapBeforeFrames = 0): void {
    this.gapBefore = gapBeforeFrames;
    if (unit.encrypted) {
      this.failedUnits += 1;
      this.onError(new Error('the stream is encrypted (SoundKit private lane); this listener has no key'));
      return;
    }
    try {
      switch (unit.codec) {
        case 'pcm':
          this.emit(unit, decodePcm(unit.data, unit.pcm ?? { float: false, bits: 24, bigEndian: false }, unit.channels));
          return;
        case 'opus':
          if (isOpusCustomFrame(unit.frames, unit.sampleRate) || (this.env.opusWasm && !webCodecs(this.env))) {
            this.decodeWasm(unit);
          } else if (webCodecs(this.env)) {
            this.decodeWebCodecs(unit);
          } else {
            this.decodeWasm(unit);
          }
          return;
        case 'flac':
          this.decodeWebCodecs(unit);
          return;
      }
    } catch (error) {
      this.failedUnits += 1;
      this.onError(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private emit(unit: AudioUnit, channels: Float32Array[]): void {
    this.decodedUnits += 1;
    const frames = channels[0]?.length ?? 0;
    this.onOutput({
      channels,
      frames,
      sampleRate: unit.sampleRate,
      ...(unit.ptsSamples !== undefined ? { ptsSamples: unit.ptsSamples } : {}),
      ...(unit.publishedUnixMs !== undefined ? { publishedUnixMs: unit.publishedUnixMs } : {}),
      ...(this.gapBefore > 0 ? { gapBeforeFrames: this.gapBefore } : {}),
    });
  }

  private decodeWasm(unit: AudioUnit): void {
    const module = this.env.opusWasm;
    if (!module) throw new Error('Opus Custom needs the SoundKit Opus WASM decoder (opts.opusWasm)');
    const custom = isOpusCustomFrame(unit.frames, unit.sampleRate);
    const key = `${unit.channels}:${custom ? unit.frames : 'std'}`;
    if (!this.wasm || this.wasmKey !== key) {
      this.wasm?.free?.();
      if (custom) {
        if (!module.Decoder.newCustom) throw new Error('this soundkit-opus WASM build has no Opus Custom decoder (build it from opus-custom-1ms)');
        this.wasm = module.Decoder.newCustom(unit.channels, unit.frames);
      } else {
        this.wasm = new module.Decoder(unit.channels, 48_000, unit.frames);
      }
      this.wasmKey = key;
    }
    const result = this.wasm.dec_frame(unit.data);
    const frames = result.decodedSize > 0 ? result.decodedSize : unit.frames;
    const planar = deinterleaveInt16(result.output, unit.channels, frames);
    result.free?.();
    this.emit(unit, planar);
  }

  private decodeWebCodecs(unit: AudioUnit): void {
    const AD = webCodecs(this.env);
    if (!AD) throw new Error(`${unit.codec} needs WebCodecs AudioDecoder, which this browser lacks`);
    const key = `${unit.codec}:${unit.sampleRate}:${unit.channels}`;
    if (!this.wc || this.wcKey !== key || this.wc.state === 'closed') {
      this.closeWebCodecs();
      this.wc = new AD({
        output: (data) => this.onAudioData(data),
        error: (error) => {
          this.failedUnits += 1;
          this.onError(error);
        },
      });
      const config: AudioDecoderConfig = { codec: unit.codec, sampleRate: unit.sampleRate, numberOfChannels: unit.channels };
      if (unit.codec === 'flac') {
        config.description =
          this.env.flacDescription ?? flacDescription({ sampleRate: unit.sampleRate, channels: unit.channels, bitsPerSample: this.env.flacBits ?? 24 });
      } else if (this.env.opusDescription) {
        config.description = this.env.opusDescription;
      }
      this.wc.configure(config);
      this.wcKey = key;
    }
    // Timestamps (µs) key the metadata of each unit; WebCodecs returns them on output.
    const timestamp = this.wcClock;
    this.wcClock += Math.max(1, Math.round((unit.frames * 1_000_000) / unit.sampleRate));
    this.wcMeta.set(timestamp, {
      sampleRate: unit.sampleRate,
      gapBeforeFrames: this.gapBefore,
      ...(unit.ptsSamples !== undefined ? { ptsSamples: unit.ptsSamples } : {}),
      ...(unit.publishedUnixMs !== undefined ? { publishedUnixMs: unit.publishedUnixMs } : {}),
    });
    if (this.wcMeta.size > 4096) {
      const first = this.wcMeta.keys().next().value;
      if (first !== undefined) this.wcMeta.delete(first);
    }
    const EAC = (globalThis as { EncodedAudioChunk?: typeof EncodedAudioChunk }).EncodedAudioChunk;
    if (!EAC) throw new Error('WebCodecs EncodedAudioChunk is missing');
    this.wc.decode(new EAC({ type: 'key', timestamp, data: unit.data }));
  }

  private onAudioData(data: AudioData): void {
    try {
      const meta = this.wcMeta.get(data.timestamp);
      this.wcMeta.delete(data.timestamp);
      const frames = data.numberOfFrames;
      const channels: Float32Array[] = [];
      for (let c = 0; c < data.numberOfChannels; c += 1) {
        const plane = new Float32Array(frames);
        data.copyTo(plane, { planeIndex: c, format: 'f32-planar' });
        channels.push(plane);
      }
      this.decodedUnits += 1;
      this.onOutput({
        channels,
        frames,
        sampleRate: data.sampleRate,
        ...(meta?.ptsSamples !== undefined ? { ptsSamples: meta.ptsSamples } : {}),
        ...(meta?.publishedUnixMs !== undefined ? { publishedUnixMs: meta.publishedUnixMs } : {}),
        ...(meta && meta.gapBeforeFrames > 0 ? { gapBeforeFrames: meta.gapBeforeFrames } : {}),
      });
    } finally {
      data.close();
    }
  }

  private closeWebCodecs(): void {
    if (this.wc && this.wc.state !== 'closed') this.wc.close();
    this.wc = undefined;
    this.wcMeta.clear();
  }

  close(): void {
    this.closeWebCodecs();
    this.wasm?.free?.();
    this.wasm = undefined;
  }
}
