// Adaptive playout target (after the Needletail player's
// StableLatencyController): raise the jitter buffer after an underrun, lower
// it again after a clean stretch, never below what the delivery jitter
// needs (p95 of observed arrival gaps).

export interface AdaptiveTargetOptions {
  initialMs: number;
  minMs: number;
  maxMs: number;
  /** Increase after an underrun: max(stepMs, 25% of the target). */
  stepMs?: number;
  /** Clean time before a decrease. */
  cleanWindowMs?: number;
  /** Underruns closer together than this raise the target once. */
  cooldownMs?: number;
}

export interface TargetChange {
  atMs: number;
  fromMs: number;
  toMs: number;
  reason: 'underrun' | 'clean' | 'jitter';
}

function p95(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
}

export class AdaptiveTarget {
  private readonly o: Required<AdaptiveTargetOptions>;
  targetMs: number;
  private lastIncreaseAt = -Infinity;
  private lastChangeAt: number;
  private readonly gaps: number[] = [];
  readonly changes: TargetChange[] = [];

  constructor(options: AdaptiveTargetOptions, nowMs = 0) {
    this.o = { stepMs: 10, cleanWindowMs: 30_000, cooldownMs: 2_000, ...options };
    this.targetMs = this.clamp(options.initialMs);
    this.lastChangeAt = nowMs;
  }

  private clamp(ms: number): number {
    return Math.min(this.o.maxMs, Math.max(this.o.minMs, ms));
  }

  /** Floor from delivery jitter: p95 of arrival gaps plus a quantum of margin. */
  jitterFloorMs(): number {
    return Math.max(this.o.minMs, (p95(this.gaps) ?? 0) + 3);
  }

  /** Record the gap between two deliveries (part responses or datagram bursts), ms. */
  observeArrivalGap(ms: number, nowMs: number): TargetChange | undefined {
    if (!Number.isFinite(ms) || ms < 0 || ms > 5_000) return undefined;
    this.gaps.push(ms);
    if (this.gaps.length > 200) this.gaps.shift();
    const floor = this.clamp(this.jitterFloorMs());
    if (this.gaps.length >= 20 && floor > this.targetMs) return this.set(floor, 'jitter', nowMs);
    return undefined;
  }

  underrun(nowMs: number): TargetChange | undefined {
    if (nowMs - this.lastIncreaseAt < this.o.cooldownMs) return undefined;
    const step = Math.max(this.o.stepMs, this.targetMs * 0.25);
    return this.set(this.targetMs + step, 'underrun', nowMs);
  }

  /** Call periodically; lowers the target after a clean window. */
  tick(nowMs: number): TargetChange | undefined {
    if (nowMs - this.lastChangeAt < this.o.cleanWindowMs) return undefined;
    const floor = this.clamp(this.jitterFloorMs());
    if (this.targetMs <= floor) return undefined;
    return this.set(Math.max(floor, this.targetMs - this.o.stepMs), 'clean', nowMs);
  }

  private set(ms: number, reason: TargetChange['reason'], nowMs: number): TargetChange | undefined {
    const next = Math.round(this.clamp(ms) * 10) / 10;
    if (Math.abs(next - this.targetMs) < 0.05) return undefined;
    const change = { atMs: nowMs, fromMs: this.targetMs, toMs: next, reason };
    if (next > this.targetMs) this.lastIncreaseAt = nowMs;
    this.lastChangeAt = nowMs;
    this.targetMs = next;
    this.changes.push(change);
    if (this.changes.length > 100) this.changes.shift();
    return change;
  }
}
