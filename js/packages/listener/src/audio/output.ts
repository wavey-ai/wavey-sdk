// Web Audio output: an AudioContext at the stream's rate and the playout
// worklet. Browser only; created inside play() (a user gesture) because
// browsers keep an AudioContext suspended until one.

import { ListenerError, errorMessage } from '../errors';
import { PROCESSOR_NAME, workletSource, type FromWorklet, type ToWorklet } from './worklet';

export interface AudioOutputOptions {
  sampleRate: number;
  channels: number;
  targetMs: number;
  slackMs: number;
  /** Ring capacity, ms (default 4000). */
  capacityMs?: number;
  volume?: number;
  AudioContext?: typeof AudioContext;
  onMessage: (message: FromWorklet) => void;
}

export class AudioOutput {
  private readonly o: AudioOutputOptions;
  private context: AudioContext | undefined;
  private node: AudioWorkletNode | undefined;
  private gain: GainNode | undefined;
  private moduleUrl: string | undefined;

  constructor(options: AudioOutputOptions) {
    this.o = options;
  }

  get sampleRate(): number {
    return this.context?.sampleRate ?? this.o.sampleRate;
  }

  /** What the device adds after the worklet, ms. */
  get outputLatencyMs(): number {
    const ctx = this.context;
    if (!ctx) return 0;
    const out = (ctx as AudioContext & { outputLatency?: number }).outputLatency;
    return ((Number.isFinite(out) ? (out as number) : 0) + (ctx.baseLatency || 0)) * 1000;
  }

  get state(): AudioContextState | 'closed-or-none' {
    return this.context?.state ?? 'closed-or-none';
  }

  async start(): Promise<void> {
    const Ctx = this.o.AudioContext ?? (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
    if (!Ctx) throw new ListenerError('audio_error', 'Web Audio (AudioContext) is not available in this browser');
    try {
      this.context = new Ctx({ sampleRate: this.o.sampleRate, latencyHint: 'interactive' });
    } catch {
      // The worklet does not resample: an engine that refuses the stream's
      // rate is reported rather than played at the wrong speed.
      throw new ListenerError('audio_error', `this browser cannot open an AudioContext at ${this.o.sampleRate} Hz`);
    }
    if (!this.context.audioWorklet) {
      throw new ListenerError('audio_error', 'AudioWorklet is not available (it needs a secure context: https or localhost)');
    }
    try {
      this.moduleUrl = URL.createObjectURL(new Blob([workletSource()], { type: 'text/javascript' }));
      await this.context.audioWorklet.addModule(this.moduleUrl);
      const rate = this.context.sampleRate;
      const frames = (ms: number) => Math.round((ms * rate) / 1000);
      this.node = new AudioWorkletNode(this.context, PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [this.o.channels],
        processorOptions: {
          channels: this.o.channels,
          capacityFrames: frames(this.o.capacityMs ?? 4000),
          targetFrames: frames(this.o.targetMs),
          slackFrames: frames(this.o.slackMs),
        },
      });
      this.node.port.onmessage = (event: MessageEvent<FromWorklet>) => this.o.onMessage(event.data);
      this.gain = this.context.createGain();
      this.gain.gain.value = this.o.volume ?? 1;
      this.node.connect(this.gain).connect(this.context.destination);
      await this.context.resume();
    } catch (error) {
      await this.close();
      throw new ListenerError('audio_error', `could not start audio: ${errorMessage(error)}`, { cause: error });
    }
  }

  private post(message: ToWorklet, transfer: Transferable[] = []): void {
    this.node?.port.postMessage(message, transfer);
  }

  push(channels: Float32Array[], publishedUnixMs?: number): void {
    const msg: ToWorklet = publishedUnixMs !== undefined ? { t: 'push', ch: channels, pub: publishedUnixMs } : { t: 'push', ch: channels };
    this.post(msg, channels.map((c) => c.buffer as ArrayBuffer));
  }

  gap(frames: number): void {
    if (frames > 0) this.post({ t: 'gap', frames });
  }

  setTarget(targetMs: number, slackMs: number): void {
    const rate = this.sampleRate;
    this.post({ t: 'target', target: Math.round((targetMs * rate) / 1000), slack: Math.round((slackMs * rate) / 1000) });
  }

  /** Drop the oldest buffered audio down to keepMs (counted as dropped by the worklet). */
  trim(keepMs: number): void {
    this.post({ t: 'trim', keep: Math.max(0, Math.round((keepMs * this.sampleRate) / 1000)) });
  }

  reset(): void {
    this.post({ t: 'reset' });
  }

  setVolume(volume: number): void {
    if (this.gain) this.gain.gain.value = Math.max(0, volume);
  }

  async close(): Promise<void> {
    this.node?.disconnect();
    this.node = undefined;
    if (this.moduleUrl) URL.revokeObjectURL(this.moduleUrl);
    this.moduleUrl = undefined;
    const ctx = this.context;
    this.context = undefined;
    if (ctx && ctx.state !== 'closed') await ctx.close().catch(() => undefined);
  }
}
