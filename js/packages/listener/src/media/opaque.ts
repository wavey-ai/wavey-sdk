// Opaque LL-HLS parts (partN.bin) carry the producer's bytes as they were
// published: SoundKit v2 packets from the Needletail AEP1 sender and DAW
// Opus lane, or bare PCM/FLAC from a lossless producer. Nothing in the part
// says which, so SoundKit framing is detected and the rest comes from the
// stream's description in the listen response.

import type { AudioUnit, PcmFormat } from './unit';
import { looksLikeSoundKit, soundKitUnit, splitSoundKit } from './soundkit';
import { flacFrameBlockSize, isFlacFrame } from './flac';

export type StreamCodec = 'opus' | 'opus-custom' | 'flac' | 'pcm';

export interface OpaqueHints {
  codec: StreamCodec;
  channels: number;
  sampleRate: number;
  /** Samples per producer frame (frame_us of the stream at its rate). */
  frameSamples: number;
  /** Bare PCM layout; Needletail's lossless producers send S24LE. */
  pcm?: PcmFormat;
}

export const DEFAULT_BARE_PCM: PcmFormat = { float: false, bits: 24, bigEndian: false };

export function opaqueUnits(bytes: Uint8Array, hints: OpaqueHints, ptsSamples?: number): AudioUnit[] {
  if (bytes.length === 0) return [];
  if (looksLikeSoundKit(bytes)) {
    return splitSoundKit(bytes).map(soundKitUnit);
  }
  const base = {
    sampleRate: hints.sampleRate,
    channels: hints.channels,
    data: bytes,
    ...(ptsSamples !== undefined ? { ptsSamples } : {}),
  };
  switch (hints.codec) {
    case 'pcm': {
      const pcm = hints.pcm ?? DEFAULT_BARE_PCM;
      const frameBytes = (pcm.bits / 8) * hints.channels;
      if (bytes.length % frameBytes !== 0) {
        throw new Error(`bare PCM part of ${bytes.length} bytes is not whole ${hints.channels}-channel ${pcm.bits}-bit frames`);
      }
      return [{ codec: 'pcm', pcm, frames: bytes.length / frameBytes, ...base }];
    }
    case 'flac': {
      if (!isFlacFrame(bytes)) throw new Error('opaque FLAC part is neither SoundKit nor a FLAC frame');
      return [{ codec: 'flac', frames: flacFrameBlockSize(bytes) ?? hints.frameSamples, ...base }];
    }
    case 'opus':
    case 'opus-custom':
      // A bare Opus packet: one producer frame.
      return [{ codec: 'opus', frames: hints.frameSamples, ...base }];
  }
}
