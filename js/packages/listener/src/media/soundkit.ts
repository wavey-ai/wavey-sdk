// SoundKit v2 packet framing (the producer framing of Needletail's opaque
// audio lanes). Layout, big endian:
//   word 0: magic(6)=0x2b version(2)=2 flags(8) encoding(4) rate code(4) channels-1(5) bits code(3)
//   word 1: payload size(16) frame count(16), or 0xffffffff then u32 size, u32 frames
//   then optional id (u32 or u64), pts (u64), packet CRC-32 (u32) over header-before-CRC + payload.

import { crc32, view } from '../bytes';
import type { AudioUnit, PcmFormat } from './unit';
import { safePts } from './unit';

export const SOUNDKIT_MAGIC = 0x2b;
export const SOUNDKIT_VERSION = 2;
const SAMPLE_RATES = [8000, 12000, 16000, 24000, 32000, 44100, 48000, 88200, 96000, 176400, 192000] as const;
const BITS = [0, 8, 16, 24, 32, 64] as const;

const FLAG_ID = 1 << 0;
const FLAG_ID_U64 = 1 << 1;
const FLAG_PTS = 1 << 2;
const FLAG_CRC = 1 << 3;
const FLAG_BIG_ENDIAN = 1 << 4;
const FLAG_EXTENDED = 1 << 5;
const FLAG_DISCONTINUITY = 1 << 6;
const FLAG_ENCRYPTED = 1 << 7;

export enum SoundKitEncoding {
  PcmSigned = 0,
  PcmFloat = 1,
  Opus = 2,
  Flac = 3,
  Aac = 4,
}

export interface SoundKitHeader {
  encoding: SoundKitEncoding;
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  bigEndian: boolean;
  payloadSize: number;
  frameCount: number;
  id?: bigint;
  pts?: bigint;
  crc32?: number;
  discontinuity: boolean;
  encrypted: boolean;
  headerBytes: number;
}

export interface SoundKitPacket {
  header: SoundKitHeader;
  payload: Uint8Array;
}

export class SoundKitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SoundKitError';
  }
}

/** Whether the bytes at `offset` start like a SoundKit v2 header. */
export function looksLikeSoundKit(bytes: Uint8Array, offset = 0): boolean {
  if (bytes.length - offset < 8) return false;
  const b0 = bytes[offset] ?? 0;
  return b0 >>> 2 === SOUNDKIT_MAGIC && (b0 & 0x3) === SOUNDKIT_VERSION;
}

export function decodeSoundKitHeader(bytes: Uint8Array, offset = 0): SoundKitHeader {
  if (bytes.length - offset < 8) throw new SoundKitError('SoundKit header is truncated');
  const dv = view(bytes);
  const word = dv.getUint32(offset, false);
  const sizes = dv.getUint32(offset + 4, false);
  if (word >>> 26 !== SOUNDKIT_MAGIC) throw new SoundKitError('not a SoundKit packet (bad magic)');
  if (((word >>> 24) & 0x3) !== SOUNDKIT_VERSION) throw new SoundKitError('unsupported SoundKit version');
  const flags = (word >>> 16) & 0xff;
  const encoding = (word >>> 12) & 0xf;
  if (encoding > SoundKitEncoding.Aac) throw new SoundKitError(`unknown SoundKit encoding ${encoding}`);
  const sampleRate = SAMPLE_RATES[(word >>> 8) & 0xf];
  if (sampleRate === undefined) throw new SoundKitError('bad SoundKit sample-rate code');
  const bitsPerSample = BITS[word & 0x7];
  if (bitsPerSample === undefined) throw new SoundKitError('bad SoundKit bits code');
  const channels = ((word >>> 3) & 0x1f) + 1;
  if ((flags & FLAG_ID_U64) !== 0 && (flags & FLAG_ID) === 0) throw new SoundKitError('u64 id flag without id');

  let at = offset + 8;
  let payloadSize: number;
  let frameCount: number;
  if (flags & FLAG_EXTENDED) {
    if (sizes !== 0xffffffff) throw new SoundKitError('extended sizes need the short-size sentinel');
    if (bytes.length - at < 8) throw new SoundKitError('SoundKit header is truncated');
    payloadSize = dv.getUint32(at, false);
    frameCount = dv.getUint32(at + 4, false);
    at += 8;
  } else {
    payloadSize = sizes >>> 16;
    frameCount = sizes & 0xffff;
  }
  let id: bigint | undefined;
  if (flags & FLAG_ID) {
    const wide = (flags & FLAG_ID_U64) !== 0;
    if (bytes.length - at < (wide ? 8 : 4)) throw new SoundKitError('SoundKit header is truncated');
    id = wide ? dv.getBigUint64(at, false) : BigInt(dv.getUint32(at, false));
    at += wide ? 8 : 4;
  }
  let pts: bigint | undefined;
  if (flags & FLAG_PTS) {
    if (bytes.length - at < 8) throw new SoundKitError('SoundKit header is truncated');
    pts = dv.getBigUint64(at, false);
    at += 8;
  }
  let crc: number | undefined;
  if (flags & FLAG_CRC) {
    if (bytes.length - at < 4) throw new SoundKitError('SoundKit header is truncated');
    crc = dv.getUint32(at, false);
    at += 4;
  }
  return {
    encoding,
    sampleRate,
    channels,
    bitsPerSample,
    bigEndian: (flags & FLAG_BIG_ENDIAN) !== 0,
    payloadSize,
    frameCount,
    ...(id !== undefined ? { id } : {}),
    ...(pts !== undefined ? { pts } : {}),
    ...(crc !== undefined ? { crc32: crc } : {}),
    discontinuity: (flags & FLAG_DISCONTINUITY) !== 0,
    encrypted: (flags & FLAG_ENCRYPTED) !== 0,
    headerBytes: at - offset,
  };
}

/**
 * Split a buffer of whole SoundKit v2 packets (one LL-HLS part, a batch of
 * parts, or one AEP1 group). Throws on a partial or corrupt packet.
 */
export function splitSoundKit(bytes: Uint8Array, { verifyCrc = true } = {}): SoundKitPacket[] {
  const packets: SoundKitPacket[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    const header = decodeSoundKitHeader(bytes, offset);
    const start = offset + header.headerBytes;
    const end = start + header.payloadSize;
    if (end > bytes.length) throw new SoundKitError(`SoundKit packet at byte ${offset} is truncated`);
    const payload = bytes.subarray(start, end);
    if (verifyCrc && header.crc32 !== undefined) {
      const before = bytes.subarray(offset, start - 4);
      if (crc32(payload, crc32(before)) !== header.crc32) {
        throw new SoundKitError(`SoundKit packet at byte ${offset} fails its CRC-32`);
      }
    }
    packets.push({ header, payload });
    offset = end;
  }
  return packets;
}

export function soundKitPcmFormat(header: SoundKitHeader): PcmFormat | undefined {
  if (header.encoding === SoundKitEncoding.PcmFloat && header.bitsPerSample === 32) {
    return { float: true, bits: 32, bigEndian: header.bigEndian };
  }
  if (header.encoding === SoundKitEncoding.PcmSigned) {
    const bits = header.bitsPerSample;
    if (bits === 16 || bits === 24 || bits === 32) return { float: false, bits, bigEndian: header.bigEndian };
  }
  return undefined;
}

/** A SoundKit packet as an AudioUnit, or an explanation of why it is not playable. */
export function soundKitUnit(packet: SoundKitPacket): AudioUnit {
  const { header, payload } = packet;
  const pts = header.pts !== undefined ? safePts(header.pts) : undefined;
  const base = {
    sampleRate: header.sampleRate,
    channels: header.channels,
    frames: header.frameCount,
    data: payload,
    ...(pts !== undefined ? { ptsSamples: pts } : {}),
    ...(header.encrypted ? { encrypted: true } : {}),
    ...(header.discontinuity ? { discontinuity: true } : {}),
  };
  switch (header.encoding) {
    case SoundKitEncoding.Opus:
      return { codec: 'opus', ...base };
    case SoundKitEncoding.Flac:
      return { codec: 'flac', ...base };
    case SoundKitEncoding.PcmSigned:
    case SoundKitEncoding.PcmFloat: {
      const pcm = soundKitPcmFormat(header);
      if (!pcm) throw new SoundKitError(`SoundKit PCM with ${header.bitsPerSample} bits is not supported`);
      return { codec: 'pcm', pcm, ...base };
    }
    default:
      throw new SoundKitError('SoundKit AAC is not carried on Wavey audio lanes');
  }
}

/** Test and tooling helper: frame a payload as SoundKit v2 (with PTS and CRC). */
export function encodeSoundKit(init: {
  encoding: SoundKitEncoding;
  sampleRate: number;
  channels: number;
  bitsPerSample?: number;
  frameCount: number;
  pts?: bigint;
  crc?: boolean;
  encrypted?: boolean;
  payload: Uint8Array;
}): Uint8Array {
  const rateCode = SAMPLE_RATES.indexOf(init.sampleRate as (typeof SAMPLE_RATES)[number]);
  const bitsCode = BITS.indexOf((init.bitsPerSample ?? 0) as (typeof BITS)[number]);
  if (rateCode < 0 || bitsCode < 0) throw new SoundKitError('unsupported rate or bits');
  const extended = init.payload.length > 0xfffe || init.frameCount > 0xfffe;
  let flags = 0;
  if (init.pts !== undefined) flags |= FLAG_PTS;
  if (init.crc) flags |= FLAG_CRC;
  if (extended) flags |= FLAG_EXTENDED;
  if (init.encrypted) flags |= FLAG_ENCRYPTED;
  const length = 8 + (extended ? 8 : 0) + (init.pts !== undefined ? 8 : 0) + (init.crc ? 4 : 0);
  const out = new Uint8Array(length + init.payload.length);
  const dv = view(out);
  const word =
    ((SOUNDKIT_MAGIC << 26) | (SOUNDKIT_VERSION << 24) | (flags << 16) | (init.encoding << 12) | (rateCode << 8) | ((init.channels - 1) << 3) | bitsCode) >>> 0;
  dv.setUint32(0, word, false);
  let at = 8;
  if (extended) {
    dv.setUint32(4, 0xffffffff, false);
    dv.setUint32(8, init.payload.length, false);
    dv.setUint32(12, init.frameCount, false);
    at = 16;
  } else {
    dv.setUint32(4, ((init.payload.length << 16) | init.frameCount) >>> 0, false);
  }
  if (init.pts !== undefined) {
    dv.setBigUint64(at, init.pts, false);
    at += 8;
  }
  out.set(init.payload, length);
  if (init.crc) {
    const crc = crc32(init.payload, crc32(out.subarray(0, at)));
    dv.setUint32(at, crc, false);
  }
  return out;
}
