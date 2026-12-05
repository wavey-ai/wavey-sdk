// Needletail tail batches, shared by the browser lane (lanes/hls.ts) and the
// `wavey listen` CLI (it imports this file as @wavey/listener/tail).
//
//   GET <playlist dir>/tail?after=N&parts=K
//
// blocks until K consecutive parts after N exist and returns their bytes back
// to back. Headers: x-sequence-start / x-sequence-end (the batch's first and
// last part); x-sequence (the last part) is the only one Needletail exposes
// to cross-origin pages. When N has left the edge's window the batch starts
// later than N + 1 (the parts in between are lost). K is at most 200 (and at
// most the edge's retained window).
//
// No DOM types here: this module runs in browsers and in Node.

import { splitSoundKit } from '../media/soundkit';

export { partSequenceOf } from './playlist';

/** The most parts one tail request may ask for (av-mesh MAX_LLHLS_TAIL_PARTS). */
export const MAX_TAIL_PARTS = 200;

/** The tail URL next to a media playlist. Extra query parameters (CMCD) are kept. */
export function tailUrl(playlistUrl: string, after: number, parts: number, extra: Record<string, string> = {}): string {
  const u = new URL('tail', playlistUrl);
  u.search = '';
  u.searchParams.set('after', String(after));
  u.searchParams.set('parts', String(Math.max(1, Math.min(MAX_TAIL_PARTS, Math.floor(parts)))));
  for (const [k, v] of Object.entries(extra)) u.searchParams.set(k, v);
  return u.toString();
}

function headerNumber(get: (name: string) => string | null | undefined, name: string): number | undefined {
  const v = get(name);
  if (v === null || v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : undefined;
}

/** The batch's sequence headers (end falls back to x-sequence). */
export function tailHeaders(get: (name: string) => string | null | undefined): { start?: number; end?: number } {
  const start = headerNumber(get, 'x-sequence-start');
  const end = headerNumber(get, 'x-sequence-end') ?? headerNumber(get, 'x-sequence');
  return { ...(start !== undefined ? { start } : {}), ...(end !== undefined ? { end } : {}) };
}

export interface TailBatch {
  /** First part in the batch. */
  first: number;
  /** Last part in the batch. */
  last: number;
  /** Parts in the batch. */
  count: number;
  /** Parts between `after` and `first` the edge no longer had (lost). */
  skipped: number;
  /** The start was derived (x-sequence alone and fewer parts than end - after). */
  derivedStart: boolean;
}

/**
 * Where a batch sits. `units` is the parts counted in the body when known
 * (opaque parts are one unit each; fMP4 one moof each); it places a batch
 * that came with x-sequence alone and started past a hole.
 */
export function placeTailBatch(input: { after: number; requested: number; start?: number; end?: number; units?: number }): TailBatch {
  const { after, end } = input;
  let start = input.start;
  let derivedStart = false;
  if (start === undefined && end !== undefined && input.units !== undefined && input.units > 0 && input.units < end - after) {
    start = end - input.units + 1;
    derivedStart = true;
  }
  const first = start ?? after + 1;
  const count = end !== undefined ? Math.max(0, end - first + 1) : (input.units ?? input.requested);
  const last = end ?? first + count - 1;
  return { first, last, count, skipped: Math.max(0, first - after - 1), derivedStart };
}

/**
 * Splits a batch of opaque parts into one byte range per part when the parts
 * are SoundKit packets (the AEP1 sender's and DAW lanes' framing; one packet
 * per part). Undefined when the bytes are not SoundKit (bare PCM/FLAC).
 */
export function splitTailParts(bytes: Uint8Array): Uint8Array[] | undefined {
  if (bytes.length < 8) return bytes.length === 0 ? [] : undefined;
  const b0 = bytes[0] ?? 0;
  if (b0 >>> 2 !== 0x2b || (b0 & 0x3) !== 2) return undefined;
  try {
    let offset = 0;
    return splitSoundKit(bytes, { verifyCrc: false }).map((p) => {
      const end = p.payload.byteOffset - bytes.byteOffset + p.payload.length;
      const part = bytes.subarray(offset, end);
      offset = end;
      return part;
    });
  } catch {
    return undefined;
  }
}
