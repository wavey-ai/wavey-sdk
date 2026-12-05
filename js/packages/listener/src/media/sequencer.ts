// Keeps one ordered timeline out of units that may arrive twice (two edges
// during a move, a part fetched again after a retry) or not at all (loss).
// Decisions are made before decoding so a stateful decoder (Opus) sees each
// frame once, in order.

import type { AudioUnit } from './unit';

export interface SequencerOptions {
  /** Gaps up to this many samples are filled with silence to keep timing. */
  maxConcealSamples: number;
  /** A PTS this far behind the timeline is a restart, not a duplicate. */
  restartBehindSamples: number;
}

export type SequenceDecision =
  | { play: false; reason: 'duplicate' }
  | { play: true; gapSamples: number; lostSamples: number; restart: boolean };

export class Sequencer {
  private readonly o: SequencerOptions;
  private next: number | undefined;
  duplicates = 0;
  lostSamples = 0;
  restarts = 0;

  constructor(options: Partial<SequencerOptions> & { sampleRate?: number } = {}) {
    const rate = options.sampleRate ?? 48_000;
    this.o = {
      maxConcealSamples: options.maxConcealSamples ?? Math.round(rate * 0.2),
      restartBehindSamples: options.restartBehindSamples ?? rate * 10,
    };
  }

  /** The next expected PTS, if known. */
  get expected(): number | undefined {
    return this.next;
  }

  accept(unit: Pick<AudioUnit, 'ptsSamples' | 'frames' | 'discontinuity'>): SequenceDecision {
    const pts = unit.ptsSamples;
    if (pts === undefined) {
      // No timeline: play in arrival order.
      if (this.next !== undefined) this.next += unit.frames;
      return { play: true, gapSamples: 0, lostSamples: 0, restart: false };
    }
    if (this.next === undefined || unit.discontinuity || pts < this.next - this.o.restartBehindSamples) {
      const restart = this.next !== undefined;
      if (restart) this.restarts += 1;
      this.next = pts + unit.frames;
      return { play: true, gapSamples: 0, lostSamples: 0, restart };
    }
    if (pts < this.next) {
      this.duplicates += 1;
      return { play: false, reason: 'duplicate' };
    }
    const missing = pts - this.next;
    this.next = pts + unit.frames;
    if (missing === 0) return { play: true, gapSamples: 0, lostSamples: 0, restart: false };
    this.lostSamples += missing;
    return { play: true, gapSamples: missing <= this.o.maxConcealSamples ? missing : 0, lostSamples: missing, restart: false };
  }

  reset(): void {
    this.next = undefined;
  }
}
