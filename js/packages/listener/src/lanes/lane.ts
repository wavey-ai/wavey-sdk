// What a lane (LL-HLS or WebTransport) hands the listener.

import type { Lane } from '@wavey/protocol';
import type { AudioUnit } from '../media/unit';
import type { Mp4Init } from '../media/mp4';

export type FailureKind =
  /** The edge is draining: it redirected a playlist reload or said 410. */
  | 'drain'
  /** The edge is full (429) and named alternates. */
  | 'overload'
  /** The edge has no source or no such stream (503/404), or the session closed. */
  | 'unavailable'
  /** Network errors, timeouts. */
  | 'network'
  /** The bytes could not be parsed. */
  | 'media';

export interface LaneFailure {
  kind: FailureKind;
  message: string;
  status?: number;
  /** Alternate edge URLs the edge named (X-Needletail-Alternate-Edges). */
  alternates?: string[];
  /** The lane keeps running (a drain redirect still serves media). */
  recoverable: boolean;
}

export interface LaneSink {
  /**
   * Units in delivery order, with the bytes and parts they came from.
   * behindMs: how far the batch's last part is behind the newest part the
   * edge has said it holds (clock-free; an underestimate, never more).
   */
  units(units: AudioUnit[], received: { bytes: number; parts: number; behindMs?: number }): void;
  /** Parts the edge marked missing (GAP=YES) or that were skipped. */
  lost(parts: number): void;
  /** Time between two deliveries, ms (feeds the jitter floor). */
  arrival(gapMs: number): void;
  /** An fMP4 init was read (codec descriptions for the decoder). */
  init?(init: Mp4Init): void;
  failure(failure: LaneFailure): void;
  /** The lane jumped to the live edge after resync(): the media it skipped. */
  resynced?(skipped: { parts: number; ms: number }): void;
}

export interface MediaLane {
  readonly kind: Lane;
  /** Resolves once the lane is connected and reading; rejects if it cannot start. */
  start(): Promise<void>;
  stop(): void;
  /**
   * Jump to the live edge at the next request (the listener fell behind).
   * Lanes that are always live (WebTransport datagrams) do not have it.
   */
  resync?(): void;
}

export function alternatesFrom(headers: Headers): string[] {
  const value = headers.get('x-needletail-alternate-edges');
  if (!value) return [];
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}
