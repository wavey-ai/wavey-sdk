// The AudioWorklet module, built at runtime from the playout classes'
// source so the SDK ships as one file (no separate worklet URL to host).

import { PlanarRing, PlayoutController, TimeMarks } from './ring';

export const PROCESSOR_NAME = 'wavey-playout';

export interface WorkletOptions {
  channels: number;
  capacityFrames: number;
  targetFrames: number;
  slackFrames: number;
}

export type ToWorklet =
  | { t: 'push'; ch: Float32Array[]; pub?: number }
  | { t: 'gap'; frames: number }
  | { t: 'target'; target: number; slack: number }
  | { t: 'reset' }
  /** Drop the oldest audio down to `keep` frames (resync: the buffer held far more than the target). */
  | { t: 'trim'; keep: number }
  | { t: 'pause' }
  | { t: 'resume' };

export type FromWorklet =
  | { t: 'started'; time: number }
  | {
      t: 'stats';
      time: number;
      wallMs: number;
      buffered: number;
      underruns: number;
      dropped: number;
      silent: number;
      /** PlayoutController.stallFrames (absent from older worklets). */
      stalled?: number;
      played: number;
      overflow: number;
      state: 'idle' | 'buffering' | 'playing';
      /** Publisher time (Unix ms) of the frame being played, when known. */
      playingPubMs?: number;
    };

export function workletSource(): string {
  return `"use strict";
const PlanarRing = (${PlanarRing.toString()});
const PlayoutController = (${PlayoutController.toString()});
const TimeMarks = (${TimeMarks.toString()});
class WaveyPlayoutProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = options.processorOptions;
    this.ring = new PlanarRing(o.channels, o.capacityFrames);
    this.ctl = new PlayoutController(o.targetFrames, o.slackFrames, sampleRate * 15);
    this.marks = new TimeMarks(sampleRate);
    this.overflow = 0;
    this.lastReport = -1;
    this.started = false;
    this.port.onmessage = (event) => this.onMessage(event.data);
  }
  onMessage(m) {
    if (m.t === 'push') {
      const frames = m.ch[0] ? m.ch[0].length : 0;
      if (m.pub !== undefined) this.marks.mark(this.ring.written, m.pub);
      const n = this.ring.write(m.ch, frames);
      this.overflow += frames - n;
    } else if (m.t === 'gap') {
      this.ring.writeSilence(m.frames);
    } else if (m.t === 'target') {
      this.ctl.target = m.target;
      this.ctl.slack = m.slack;
    } else if (m.t === 'trim') {
      const extra = this.ring.size - m.keep;
      if (extra > 0) this.ctl.droppedFrames += this.ring.skip(extra);
    } else if (m.t === 'reset') {
      this.ring.clear();
      this.marks.clear();
      if (this.ctl.state !== 'idle') this.ctl.state = 'buffering';
    } else if (m.t === 'pause') {
      this.ctl.state = 'idle';
    } else if (m.t === 'resume') {
      if (this.ctl.state === 'idle') this.ctl.state = 'buffering';
    }
  }
  process(inputs, outputs) {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const frames = out[0].length;
    this.ctl.render(this.ring, out, frames);
    if (!this.started && this.ctl.firstAudioAt >= 0) {
      this.started = true;
      this.port.postMessage({ t: 'started', time: currentTime });
    }
    if (currentTime - this.lastReport >= 0.1) {
      this.lastReport = currentTime;
      const pub = this.marks.timeAt(this.ring.read);
      const stats = {
        t: 'stats', time: currentTime, wallMs: Date.now(), buffered: this.ring.size,
        underruns: this.ctl.underruns, dropped: this.ctl.droppedFrames, silent: this.ctl.silentFrames, stalled: this.ctl.stallFrames,
        played: this.ctl.playedFrames, overflow: this.overflow, state: this.ctl.state,
      };
      if (pub !== undefined) stats.playingPubMs = pub;
      this.port.postMessage(stats);
    }
    return true;
  }
}
registerProcessor(${JSON.stringify(PROCESSOR_NAME)}, WaveyPlayoutProcessor);
`;
}
