// One coded audio unit, whatever lane or container it came from.

export type UnitCodec = 'pcm' | 'opus' | 'flac';

export interface PcmFormat {
  float: boolean;
  bits: 16 | 24 | 32;
  bigEndian: boolean;
}

export interface AudioUnit {
  codec: UnitCodec;
  sampleRate: number;
  channels: number;
  /** Samples per channel the unit decodes to. */
  frames: number;
  /**
   * Position of the first sample on the publication's sample clock, when the
   * container carries one (SoundKit PTS, fMP4 tfdt, AEP1 pts_samples).
   */
  ptsSamples?: number;
  /** Set for PCM units. */
  pcm?: PcmFormat;
  data: Uint8Array;
  /** SoundKit's encrypted flag: the payload cannot be decoded without the key. */
  encrypted?: boolean;
  discontinuity?: boolean;
  /** Publisher wall clock of the first sample (Unix ms), when known. */
  publishedUnixMs?: number;
}

/** Largest PTS that converts to a JS number without loss. */
export function safePts(value: bigint): number | undefined {
  return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : undefined;
}
