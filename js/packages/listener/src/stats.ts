// Listener statistics: what the app sees (stats()) and what the beacon sends.
//
// Latency is publisher clock to speaker: the wall time (corrected by the
// clock offset to the API) plus the device's output latency, minus the
// publisher time of the sample being played. The publisher time comes from
// PROGRAM-DATE-TIME (LL-HLS) or the AEP1 sender's clock (WebTransport). It
// is only as good as the two clocks: without server_time_ms from the API the
// estimate carries the browser's clock error (often tens of ms).

import type { Lane, ListenerStats } from '@wavey/protocol';

/**
 * Offset to add to the local clock to get the API's clock.
 *
 * The API stamps server_time_ms when it builds the answer, after its own
 * work (a Cloudflare Worker's clock only advances at I/O, so the stamp is
 * the time after its last database read): the stamp sits one network leg
 * before the answer arrived, not in the middle of the round trip. A slow
 * /v1/listen (300 ms) made the midpoint estimate 140+ ms wrong (measured
 * 24 Nov: clock_offset_ms 147 on an NTP-synced host). The leg is taken as
 * min(rtt/2, maxLegMs). The true offset lies in [server - end, server - start];
 * this estimate always stays inside that range.
 */
export function clockOffsetMs(serverTimeMs: number, requestStartMs: number, responseEndMs: number, maxLegMs = 10): number {
  const rtt = Math.max(0, responseEndMs - requestStartMs);
  return serverTimeMs + Math.min(rtt / 2, maxLegMs) - responseEndMs;
}

export function estimateLatencyMs(input: {
  /** Local wall clock when playingPubMs was sampled. */
  wallMs: number;
  clockOffsetMs: number;
  outputLatencyMs: number;
  /** Publisher time of the frame entering the output at wallMs. */
  playingPubMs: number;
}): number {
  return input.wallMs + input.clockOffsetMs + input.outputLatencyMs - input.playingPubMs;
}

export function median(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

export function percentileOf(values: readonly number[], p: number): number | undefined {
  if (values.length === 0) return undefined;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(s.length * p) - 1))];
}

/** Latency samples over a sliding window. */
export class LatencyWindow {
  private readonly samples: { at: number; ms: number }[] = [];
  private readonly windowMs: number;

  constructor(windowMs = 5_000) {
    this.windowMs = windowMs;
  }

  add(ms: number, at: number): void {
    if (!Number.isFinite(ms)) return;
    this.samples.push({ at, ms });
    this.prune(at);
  }

  private prune(now: number): void {
    while (this.samples.length && now - (this.samples[0] as { at: number }).at > this.windowMs) this.samples.shift();
  }

  median(now: number): number | undefined {
    this.prune(now);
    return median(this.samples.map((s) => s.ms));
  }

  p95(now: number): number | undefined {
    this.prune(now);
    return percentileOf(this.samples.map((s) => s.ms), 0.95);
  }

  clear(): void {
    this.samples.length = 0;
  }
}

/** What stats() returns: the beacon sample plus details for the page. */
export interface ListenerStatsView extends ListenerStats {
  /** Playout target, ms (adaptive). */
  target_ms: number;
  latency_p95_ms?: number;
  /** Clock correction applied to latency, ms (0 when the API gave no time). */
  clock_offset_ms: number;
  clock_corrected: boolean;
  duplicates: number;
  /** Audio dropped to catch up: buffer trims past the target and resync skips to the live edge, ms. */
  dropped_ms: number;
  /**
   * Silence while playing: each underrun's gap plus the rebuffering to the
   * target after it, ms. Startup buffering is not counted (nor are underruns).
   */
  stall_ms: number;
  /** Jumps to the live edge after falling behind (each also counted in dropped_ms). */
  resyncs: number;
  decoded_units: number;
  failed_units: number;
  /** WebTransport: repair datagrams that were ignored (no RaptorQ decoder). */
  repair_ignored: number;
  codec: string;
  decoder?: string;
  moves: number;
}

export interface StatsInput {
  sessionId: string;
  lane: Lane;
  edge: string;
  region: string;
  playing: boolean;
  targetMs: number;
  bufferMs?: number;
  latencyMs?: number;
  latencyP95Ms?: number;
  firstAudioMs?: number;
  clockOffsetMs: number;
  clockCorrected: boolean;
  codec: string;
  decoder?: string;
}

/** Cumulative counters since connect(). */
export class Counters {
  underruns = 0;
  lostParts = 0;
  receivedParts = 0;
  bytes = 0;
  duplicates = 0;
  droppedFrames = 0;
  stallFrames = 0;
  decodedUnits = 0;
  failedUnits = 0;
  repairIgnored = 0;
  moves = 0;
  resyncs = 0;
}

export function buildStats(input: StatsInput, c: Counters, sampleRate: number, nowMs: number): ListenerStatsView {
  const round = (v: number) => Math.round(v * 10) / 10;
  return {
    session_id: input.sessionId,
    ts_ms: nowMs,
    lane: input.lane,
    edge: input.edge,
    region: input.region,
    ...(input.latencyMs !== undefined ? { latency_ms: round(input.latencyMs) } : {}),
    ...(input.latencyP95Ms !== undefined ? { latency_p95_ms: round(input.latencyP95Ms) } : {}),
    ...(input.firstAudioMs !== undefined ? { first_audio_ms: round(input.firstAudioMs) } : {}),
    ...(input.bufferMs !== undefined ? { buffer_ms: round(input.bufferMs) } : {}),
    underruns: c.underruns,
    lost_parts: c.lostParts,
    received_parts: c.receivedParts,
    bytes: c.bytes,
    playing: input.playing,
    target_ms: round(input.targetMs),
    clock_offset_ms: round(input.clockOffsetMs),
    clock_corrected: input.clockCorrected,
    duplicates: c.duplicates,
    dropped_ms: round((c.droppedFrames * 1000) / sampleRate),
    stall_ms: round((c.stallFrames * 1000) / sampleRate),
    decoded_units: c.decodedUnits,
    failed_units: c.failedUnits,
    repair_ignored: c.repairIgnored,
    codec: input.codec,
    ...(input.decoder !== undefined ? { decoder: input.decoder } : {}),
    moves: c.moves,
    resyncs: c.resyncs,
  };
}

/** Only the protocol's fields: what goes on the wire. */
export function toBeaconSample(view: ListenerStatsView): ListenerStats {
  const s: ListenerStats = {
    session_id: view.session_id,
    ts_ms: view.ts_ms,
    lane: view.lane,
    edge: view.edge,
    region: view.region,
    underruns: view.underruns,
    lost_parts: view.lost_parts,
    received_parts: view.received_parts,
    bytes: view.bytes,
    playing: view.playing,
  };
  // JSON turns NaN/Infinity into null, which the API refuses (and with it the whole post).
  if (Number.isFinite(view.latency_ms)) s.latency_ms = view.latency_ms as number;
  if (Number.isFinite(view.first_audio_ms)) s.first_audio_ms = view.first_audio_ms as number;
  if (Number.isFinite(view.buffer_ms)) s.buffer_ms = view.buffer_ms as number;
  // Cumulative since play, like underruns (the API takes deltas per session).
  if (Number.isFinite(view.stall_ms) && view.stall_ms >= 0) s.stall_ms = view.stall_ms;
  return s;
}
