// AEP1: Needletail's audio-epoch datagram, as edges send it over
// WebTransport (subscription WAVEY-AUDIO-EPOCH/2 <session>) and UDP.
//
//   [8-byte big-endian stream id, only in stream-prefixed ingest mode]
//   "AEP1"
//   RQD2 header (32 bytes, little endian):
//     0  "RQD2"   4 version=2   5 header_len=32   6 kind=1 (RaptorQ)   7 flags
//     8  block_id u32   12 transfer_length u32   16 packet_sequence u32
//     20 source_symbols u16   22 symbol_size u16   24 payload_len u32   28 crc32 u32
//   RaptorQ encoding packet (payload_len bytes): SBN u8, ESI u24 (big endian), symbol
//   [8-byte little-endian AEP1 session id when flags & 2 (repair datagrams)]
//
// The code is systematic: a datagram whose ESI < source_symbols carries a
// source symbol in clear, and a source symbol is an MAE1 shard:
//   MAE1 header (72 bytes, little endian) + payload_len bytes of group payload.
// Repair datagrams (ESI >= source_symbols) need a RaptorQ decoder.

import { crc32, fourcc, view } from '../bytes';

export const AEP1_MAGIC = 'AEP1';
export const RQD2_MAGIC = 'RQD2';
export const RQD2_HEADER_LEN = 32;
export const MAE1_MAGIC = 'MAE1';
export const MAE1_HEADER_LEN = 72;
export const FLAG_PACKET_CRC32 = 1;
export const FLAG_AUDIO_SESSION_ID = 2;

export enum AudioPayloadKind {
  Pcm = 1,
  Opus = 2,
  Flac = 3,
  SoundKitV2 = 4,
}

export enum AudioSampleFormat {
  Unspecified = 0,
  S16Le = 1,
  S24Le = 2,
  S32Le = 3,
  F32Le = 4,
}

export interface Rqd2Header {
  flags: number;
  blockId: number;
  transferLength: number;
  packetSequence: number;
  sourceSymbols: number;
  symbolSize: number;
  payloadLen: number;
  crc32: number;
}

export interface Mae1Header {
  payloadKind: AudioPayloadKind;
  sampleFormat: AudioSampleFormat;
  flags: number;
  /** u64 as a decimal string (JS numbers cannot hold every u64). */
  sessionId: string;
  configGeneration: number;
  sampleRate: number;
  frameCount: number;
  epochId: bigint;
  ptsSamples: bigint;
  groupId: number;
  groupIndex: number;
  groupCount: number;
  channelStart: number;
  channelCount: number;
  fragmentIndex: number;
  fragmentCount: number;
  sourceIndex: number;
  sourceCount: number;
  payloadLen: number;
  payloadOffset: number;
  groupPayloadLen: number;
}

export type Aep1Datagram =
  | {
      role: 'source';
      streamPrefix?: bigint;
      fec: Rqd2Header;
      esi: number;
      shard: Mae1Header;
      payload: Uint8Array;
    }
  | {
      role: 'repair';
      streamPrefix?: bigint;
      fec: Rqd2Header;
      esi: number;
      /** From the repair trailer, when present. */
      sessionId?: string;
      symbol: Uint8Array;
    };

export class Aep1Error extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Aep1Error';
  }
}

export function parseRqd2Header(bytes: Uint8Array, at: number): Rqd2Header {
  if (bytes.length - at < RQD2_HEADER_LEN) throw new Aep1Error('RQD2 header is truncated');
  if (fourcc(bytes, at) !== RQD2_MAGIC) throw new Aep1Error('not an RQD2 datagram');
  if (bytes[at + 4] !== 2) throw new Aep1Error(`unsupported RQD2 version ${bytes[at + 4]}`);
  if (bytes[at + 5] !== RQD2_HEADER_LEN) throw new Aep1Error('unsupported RQD2 header length');
  if (bytes[at + 6] !== 1) throw new Aep1Error('RQD2 packet is not RaptorQ');
  const dv = view(bytes);
  return {
    flags: bytes[at + 7] ?? 0,
    blockId: dv.getUint32(at + 8, true),
    transferLength: dv.getUint32(at + 12, true),
    packetSequence: dv.getUint32(at + 16, true),
    sourceSymbols: dv.getUint16(at + 20, true),
    symbolSize: dv.getUint16(at + 22, true),
    payloadLen: dv.getUint32(at + 24, true),
    crc32: dv.getUint32(at + 28, true),
  };
}

export function parseMae1Header(symbol: Uint8Array): Mae1Header {
  if (symbol.length < MAE1_HEADER_LEN) throw new Aep1Error('MAE1 shard is truncated');
  if (fourcc(symbol, 0) !== MAE1_MAGIC) throw new Aep1Error('source symbol is not an MAE1 shard');
  if (symbol[4] !== 1) throw new Aep1Error(`unsupported MAE1 version ${symbol[4]}`);
  const dv = view(symbol);
  const kind = symbol[5] ?? 0;
  if (kind < 1 || kind > 4) throw new Aep1Error(`unknown AEP1 payload kind ${kind}`);
  const format = symbol[6] ?? 0;
  if (format > 4) throw new Aep1Error(`unknown AEP1 sample format ${format}`);
  const h: Mae1Header = {
    payloadKind: kind,
    sampleFormat: format,
    flags: symbol[7] ?? 0,
    sessionId: dv.getBigUint64(8, true).toString(),
    configGeneration: dv.getUint32(16, true),
    frameCount: dv.getUint32(20, true),
    epochId: dv.getBigUint64(24, true),
    ptsSamples: dv.getBigUint64(32, true),
    groupId: dv.getUint16(40, true),
    groupIndex: dv.getUint16(42, true),
    groupCount: dv.getUint16(44, true),
    channelStart: dv.getUint16(46, true),
    channelCount: dv.getUint16(48, true),
    fragmentIndex: dv.getUint16(50, true),
    fragmentCount: dv.getUint16(52, true),
    sourceIndex: dv.getUint16(54, true),
    sourceCount: dv.getUint16(56, true),
    payloadLen: dv.getUint16(58, true),
    payloadOffset: dv.getUint32(60, true),
    groupPayloadLen: dv.getUint32(64, true),
    sampleRate: dv.getUint32(68, true),
  };
  if (h.frameCount === 0 || h.sampleRate === 0) throw new Aep1Error('MAE1 shard has no frames or rate');
  if (h.groupCount === 0 || h.groupIndex >= h.groupCount) throw new Aep1Error('MAE1 group index out of range');
  if (h.fragmentCount === 0 || h.fragmentIndex >= h.fragmentCount) throw new Aep1Error('MAE1 fragment index out of range');
  if (h.payloadOffset + h.payloadLen > h.groupPayloadLen) throw new Aep1Error('MAE1 payload range exceeds its group');
  if (MAE1_HEADER_LEN + h.payloadLen > symbol.length) throw new Aep1Error('MAE1 payload exceeds its symbol');
  return h;
}

export function parseAep1(datagram: Uint8Array, { verifyCrc = true } = {}): Aep1Datagram {
  let at = 0;
  let streamPrefix: bigint | undefined;
  if (fourcc(datagram, 0) !== AEP1_MAGIC) {
    if (datagram.length >= 12 && fourcc(datagram, 8) === AEP1_MAGIC) {
      streamPrefix = view(datagram).getBigUint64(0, false);
      at = 8;
    } else {
      throw new Aep1Error('not an AEP1 datagram');
    }
  }
  at += 4;
  const fec = parseRqd2Header(datagram, at);
  const bodyStart = at + RQD2_HEADER_LEN;
  const trailer = fec.flags & FLAG_AUDIO_SESSION_ID ? 8 : 0;
  if (datagram.length - bodyStart !== fec.payloadLen + trailer) {
    throw new Aep1Error(`RQD2 payload is ${datagram.length - bodyStart} bytes, header says ${fec.payloadLen + trailer}`);
  }
  if (verifyCrc && fec.flags & FLAG_PACKET_CRC32) {
    const actual = crc32(datagram.subarray(bodyStart), crc32(datagram.subarray(at, at + RQD2_HEADER_LEN - 4)));
    if (actual !== fec.crc32) throw new Aep1Error('RQD2 packet fails its CRC-32');
  }
  if (fec.payloadLen < 4) throw new Aep1Error('RaptorQ packet is truncated');
  const sbn = datagram[bodyStart] ?? 0;
  if (sbn !== 0) throw new Aep1Error(`RaptorQ source block ${sbn} is not supported (one block per epoch)`);
  const esi = ((datagram[bodyStart + 1] ?? 0) << 16) | ((datagram[bodyStart + 2] ?? 0) << 8) | (datagram[bodyStart + 3] ?? 0);
  const symbol = datagram.subarray(bodyStart + 4, bodyStart + fec.payloadLen);
  const prefix = streamPrefix !== undefined ? { streamPrefix } : {};
  if (esi < fec.sourceSymbols) {
    const shard = parseMae1Header(symbol);
    if (shard.sourceIndex !== esi || shard.sourceCount !== fec.sourceSymbols) {
      throw new Aep1Error('MAE1 source identity does not match its RaptorQ packet');
    }
    return { role: 'source', ...prefix, fec, esi, shard, payload: symbol.subarray(MAE1_HEADER_LEN, MAE1_HEADER_LEN + shard.payloadLen) };
  }
  const sessionId = trailer ? view(datagram).getBigUint64(bodyStart + fec.payloadLen, true).toString() : undefined;
  return { role: 'repair', ...prefix, fec, esi, ...(sessionId !== undefined ? { sessionId } : {}), symbol };
}

/** The datagram that subscribes a WebTransport session to an edge's audio epochs. */
export function subscriptionMessage(sessionId?: string, ticket?: string): Uint8Array {
  const hasSession = sessionId !== undefined && /^\d+$/.test(sessionId);
  const hasTicket = typeof ticket === 'string' && ticket.length > 0;
  let text: string;
  if (hasSession && hasTicket) text = `WAVEY-AUDIO-EPOCH/2 ${sessionId} ${ticket}`;
  else if (hasSession) text = `WAVEY-AUDIO-EPOCH/2 ${sessionId}`;
  else if (hasTicket) text = `WAVEY-AUDIO-EPOCH/2 0 ${ticket}`;
  else text = 'WAVEY-AUDIO-EPOCH/1';
  return new TextEncoder().encode(text);
}

/**
 * Publisher wall clock of an epoch, by the Needletail AEP1 sender's
 * convention: the session id is the sender's start time in Unix ns and
 * pts_samples counts from it. Undefined when the session id is not a
 * plausible Unix-ns time (another producer).
 */
export function epochPublishedUnixMs(sessionId: string, ptsSamples: bigint, sampleRate: number): number | undefined {
  let ns: bigint;
  try {
    ns = BigInt(sessionId);
  } catch {
    return undefined;
  }
  const lo = 1_577_836_800_000_000_000n; // 2020-01-01
  const hi = 4_102_444_800_000_000_000n; // 2100-01-01
  if (ns < lo || ns > hi || sampleRate <= 0) return undefined;
  const ms = ns / 1_000_000n + (ptsSamples * 1000n) / BigInt(sampleRate);
  return Number(ms);
}

// ---- encoding (tests and tooling) ----

export interface EncodeSourceInit {
  shard: Omit<Mae1Header, 'payloadLen' | 'sourceIndex' | 'sourceCount'> & { sourceIndex?: number; sourceCount?: number };
  payload: Uint8Array;
  symbolSize: number;
  blockId: number;
  packetSequence?: number;
  streamPrefix?: bigint;
}

/** Build a source AEP1 datagram (systematic symbol: MAE1 header + payload, zero padded). */
export function encodeSourceDatagram(init: EncodeSourceInit): Uint8Array {
  const sourceIndex = init.shard.sourceIndex ?? 0;
  const sourceCount = init.shard.sourceCount ?? 1;
  const symbol = new Uint8Array(init.symbolSize);
  const sv = view(symbol);
  symbol.set([0x4d, 0x41, 0x45, 0x31], 0);
  symbol[4] = 1;
  symbol[5] = init.shard.payloadKind;
  symbol[6] = init.shard.sampleFormat;
  symbol[7] = init.shard.flags;
  sv.setBigUint64(8, BigInt(init.shard.sessionId), true);
  sv.setUint32(16, init.shard.configGeneration, true);
  sv.setUint32(20, init.shard.frameCount, true);
  sv.setBigUint64(24, init.shard.epochId, true);
  sv.setBigUint64(32, init.shard.ptsSamples, true);
  sv.setUint16(40, init.shard.groupId, true);
  sv.setUint16(42, init.shard.groupIndex, true);
  sv.setUint16(44, init.shard.groupCount, true);
  sv.setUint16(46, init.shard.channelStart, true);
  sv.setUint16(48, init.shard.channelCount, true);
  sv.setUint16(50, init.shard.fragmentIndex, true);
  sv.setUint16(52, init.shard.fragmentCount, true);
  sv.setUint16(54, sourceIndex, true);
  sv.setUint16(56, sourceCount, true);
  sv.setUint16(58, init.payload.length, true);
  sv.setUint32(60, init.shard.payloadOffset, true);
  sv.setUint32(64, init.shard.groupPayloadLen, true);
  sv.setUint32(68, init.shard.sampleRate, true);
  symbol.set(init.payload, MAE1_HEADER_LEN);
  return frame(init, sourceIndex, sourceCount, symbol, 0);
}

/** Build a repair AEP1 datagram around an opaque repair symbol. */
export function encodeRepairDatagram(init: {
  symbol: Uint8Array;
  esi: number;
  sourceCount: number;
  blockId: number;
  sessionId?: string;
}): Uint8Array {
  const trailer = init.sessionId !== undefined ? FLAG_AUDIO_SESSION_ID : 0;
  return frame({ blockId: init.blockId, symbolSize: init.symbol.length, ...(init.sessionId ? { sessionId: init.sessionId } : {}) }, init.esi, init.sourceCount, init.symbol, trailer);
}

function frame(
  init: { blockId: number; symbolSize: number; packetSequence?: number; streamPrefix?: bigint; sessionId?: string },
  esi: number,
  sourceCount: number,
  symbol: Uint8Array,
  extraFlags: number,
): Uint8Array {
  const prefixLen = init.streamPrefix !== undefined ? 8 : 0;
  const payloadLen = 4 + symbol.length;
  const trailer = extraFlags & FLAG_AUDIO_SESSION_ID ? 8 : 0;
  const out = new Uint8Array(prefixLen + 4 + RQD2_HEADER_LEN + payloadLen + trailer);
  const dv = view(out);
  if (init.streamPrefix !== undefined) dv.setBigUint64(0, init.streamPrefix, false);
  const at = prefixLen;
  out.set([0x41, 0x45, 0x50, 0x31], at);
  const h = at + 4;
  out.set([0x52, 0x51, 0x44, 0x32, 2, RQD2_HEADER_LEN, 1, FLAG_PACKET_CRC32 | extraFlags], h);
  dv.setUint32(h + 8, init.blockId, true);
  dv.setUint32(h + 12, sourceCount * symbol.length, true);
  dv.setUint32(h + 16, init.packetSequence ?? esi, true);
  dv.setUint16(h + 20, sourceCount, true);
  dv.setUint16(h + 22, symbol.length, true);
  dv.setUint32(h + 24, payloadLen, true);
  const body = h + RQD2_HEADER_LEN;
  out[body] = 0;
  out[body + 1] = (esi >>> 16) & 0xff;
  out[body + 2] = (esi >>> 8) & 0xff;
  out[body + 3] = esi & 0xff;
  out.set(symbol, body + 4);
  if (trailer) dv.setBigUint64(body + payloadLen, BigInt(init.sessionId ?? '0'), true);
  dv.setUint32(h + 28, crc32(out.subarray(body), crc32(out.subarray(h, h + 28))), true);
  return out;
}
