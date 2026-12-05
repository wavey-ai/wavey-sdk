// Reassembles AEP1 epochs into audio groups.
//
// Without a RaptorQ decoder only the systematic path works: an epoch group
// completes when all of its source fragments arrive; repair datagrams are
// counted and dropped, so a lost source datagram loses its group. With a
// RaptorQ decoder (the `music-audio-session-wasm` receiver from wavey-ai/
// raptor-fec, built for the web) every datagram goes to it and lost source
// datagrams are recovered from repair.

import { safePts, type AudioUnit, type PcmFormat } from '../media/unit';
import { looksLikeSoundKit, soundKitUnit, splitSoundKit } from '../media/soundkit';
import { Aep1Error, AudioPayloadKind, AudioSampleFormat, epochPublishedUnixMs, parseAep1, type Mae1Header } from './datagram';

export interface AudioGroup {
  sessionId: string;
  epochId: bigint;
  ptsSamples: bigint;
  sampleRate: number;
  frameCount: number;
  groupId: number;
  groupCount: number;
  channelStart: number;
  channelCount: number;
  payloadKind: AudioPayloadKind;
  sampleFormat: AudioSampleFormat;
  flags: number;
  payload: Uint8Array;
  /** Fragments the FEC decoder recovered (0 on the systematic path). */
  recoveredFragments: number;
}

/**
 * The shape of `WasmMultichannelAudioReceiver` (raptor-fec
 * crates/music-audio-session-wasm): push a whole AEP1 datagram, get the
 * groups that became exact. u64 fields come back as decimal strings.
 */
export interface FecReceiver {
  pushDatagram(datagram: Uint8Array): ReadonlyArray<Record<string, unknown>>;
  expireBefore?(ptsSamples: bigint): number;
  reset?(): void;
}

export interface ReceiverOptions {
  /** Keep only this AEP1 session (decimal u64). */
  sessionId?: string;
  /** Keep only this group (default: the first group seen, normally group 0). */
  groupId?: number;
  fec?: FecReceiver;
  /** Incomplete epochs kept at most (systematic path). */
  maxInFlight?: number;
}

export interface ReceiverCounters {
  datagrams: number;
  sourceDatagrams: number;
  repairDatagrams: number;
  /** Repair datagrams dropped because no FEC decoder is loaded. */
  repairIgnored: number;
  invalid: number;
  otherSession: number;
  groups: number;
  recoveredFragments: number;
}

interface Pending {
  header: Mae1Header;
  buffer: Uint8Array;
  have: Set<number>;
}

export class Aep1Receiver {
  private readonly options: ReceiverOptions;
  private readonly pending = new Map<string, Pending>();
  private readonly done = new Set<string>();
  private readonly doneOrder: string[] = [];
  private chosenGroup: number | undefined;
  readonly counters: ReceiverCounters = {
    datagrams: 0,
    sourceDatagrams: 0,
    repairDatagrams: 0,
    repairIgnored: 0,
    invalid: 0,
    otherSession: 0,
    groups: 0,
    recoveredFragments: 0,
  };

  constructor(options: ReceiverOptions = {}) {
    this.options = options;
    this.chosenGroup = options.groupId;
  }

  get hasFec(): boolean {
    return this.options.fec !== undefined;
  }

  push(datagram: Uint8Array): AudioGroup[] {
    this.counters.datagrams += 1;
    if (this.options.fec) return this.pushFec(datagram, this.options.fec);
    let parsed;
    try {
      parsed = parseAep1(datagram);
    } catch {
      this.counters.invalid += 1;
      return [];
    }
    if (parsed.role === 'repair') {
      this.counters.repairDatagrams += 1;
      this.counters.repairIgnored += 1;
      return [];
    }
    this.counters.sourceDatagrams += 1;
    const h = parsed.shard;
    if (this.options.sessionId !== undefined && h.sessionId !== this.options.sessionId) {
      this.counters.otherSession += 1;
      return [];
    }
    if (this.chosenGroup === undefined) this.chosenGroup = h.groupId;
    if (h.groupId !== this.chosenGroup) return [];
    const key = `${h.sessionId}:${h.epochId}:${h.groupId}`;
    if (this.done.has(key)) return [];
    if (h.fragmentCount === 1) {
      this.finish(key);
      return [this.group(h, parsed.payload.slice(), 0)];
    }
    let entry = this.pending.get(key);
    if (!entry) {
      entry = { header: h, buffer: new Uint8Array(h.groupPayloadLen), have: new Set() };
      this.pending.set(key, entry);
      this.trim();
    }
    if (entry.header.groupPayloadLen !== h.groupPayloadLen || entry.header.fragmentCount !== h.fragmentCount) {
      this.counters.invalid += 1;
      return [];
    }
    entry.buffer.set(parsed.payload, h.payloadOffset);
    entry.have.add(h.fragmentIndex);
    if (entry.have.size < h.fragmentCount) return [];
    this.pending.delete(key);
    this.finish(key);
    return [this.group(entry.header, entry.buffer, 0)];
  }

  /** Incomplete epochs dropped so far are not tracked here; loss is counted from PTS gaps downstream. */
  reset(): void {
    this.pending.clear();
    this.done.clear();
    this.doneOrder.length = 0;
    this.options.fec?.reset?.();
  }

  private pushFec(datagram: Uint8Array, fec: FecReceiver): AudioGroup[] {
    let raw: ReadonlyArray<Record<string, unknown>>;
    try {
      raw = fec.pushDatagram(datagram);
    } catch {
      this.counters.invalid += 1;
      return [];
    }
    const out: AudioGroup[] = [];
    for (const g of raw) {
      const group = groupFromFec(g);
      if (!group) {
        this.counters.invalid += 1;
        continue;
      }
      if (this.options.sessionId !== undefined && group.sessionId !== this.options.sessionId) {
        this.counters.otherSession += 1;
        continue;
      }
      if (this.chosenGroup === undefined) this.chosenGroup = group.groupId;
      if (group.groupId !== this.chosenGroup) continue;
      this.counters.groups += 1;
      this.counters.recoveredFragments += group.recoveredFragments;
      out.push(group);
    }
    return out;
  }

  private group(h: Mae1Header, payload: Uint8Array, recovered: number): AudioGroup {
    this.counters.groups += 1;
    return {
      sessionId: h.sessionId,
      epochId: h.epochId,
      ptsSamples: h.ptsSamples,
      sampleRate: h.sampleRate,
      frameCount: h.frameCount,
      groupId: h.groupId,
      groupCount: h.groupCount,
      channelStart: h.channelStart,
      channelCount: h.channelCount,
      payloadKind: h.payloadKind,
      sampleFormat: h.sampleFormat,
      flags: h.flags,
      payload,
      recoveredFragments: recovered,
    };
  }

  private finish(key: string): void {
    this.done.add(key);
    this.doneOrder.push(key);
    if (this.doneOrder.length > 1024) {
      const old = this.doneOrder.shift();
      if (old !== undefined) this.done.delete(old);
    }
  }

  private trim(): void {
    const max = this.options.maxInFlight ?? 256;
    while (this.pending.size > max) {
      const oldest = this.pending.keys().next().value;
      if (oldest === undefined) break;
      this.pending.delete(oldest);
    }
  }
}

function groupFromFec(g: Record<string, unknown>): AudioGroup | undefined {
  const str = (k: string) => (typeof g[k] === 'string' ? (g[k] as string) : typeof g[k] === 'number' ? String(g[k]) : undefined);
  const num = (k: string) => (typeof g[k] === 'number' ? (g[k] as number) : undefined);
  const payload = g['payload'];
  const sessionId = str('sessionId');
  const epochId = str('epochId');
  const pts = str('ptsSamples');
  const sampleRate = num('sampleRate');
  const frameCount = num('frameCount');
  const kind = num('payloadKind');
  if (!(payload instanceof Uint8Array) || !sessionId || !epochId || !pts || !sampleRate || !frameCount || !kind) return undefined;
  return {
    sessionId,
    epochId: BigInt(epochId),
    ptsSamples: BigInt(pts),
    sampleRate,
    frameCount,
    groupId: num('groupId') ?? 0,
    groupCount: num('groupCount') ?? 1,
    channelStart: num('channelStart') ?? 0,
    channelCount: num('channelCount') ?? 1,
    payloadKind: kind,
    sampleFormat: num('sampleFormat') ?? 0,
    flags: num('flags') ?? 0,
    payload,
    recoveredFragments: num('raptorqRecoveredFragments') ?? 0,
  };
}

function pcmFormatOf(format: AudioSampleFormat): PcmFormat | undefined {
  switch (format) {
    case AudioSampleFormat.S16Le:
      return { float: false, bits: 16, bigEndian: false };
    case AudioSampleFormat.S24Le:
      return { float: false, bits: 24, bigEndian: false };
    case AudioSampleFormat.S32Le:
      return { float: false, bits: 32, bigEndian: false };
    case AudioSampleFormat.F32Le:
      return { float: true, bits: 32, bigEndian: false };
    default:
      return undefined;
  }
}

/** An AEP1 group as playable units. */
export function groupUnits(group: AudioGroup): AudioUnit[] {
  const publishedUnixMs = epochPublishedUnixMs(group.sessionId, group.ptsSamples, group.sampleRate);
  const pts = safePts(group.ptsSamples);
  const stamp = (unit: AudioUnit, offsetSamples: number): AudioUnit => ({
    ...unit,
    ...(unit.ptsSamples === undefined && pts !== undefined ? { ptsSamples: pts + offsetSamples } : {}),
    ...(publishedUnixMs !== undefined ? { publishedUnixMs: publishedUnixMs + (offsetSamples * 1000) / group.sampleRate } : {}),
  });
  switch (group.payloadKind) {
    case AudioPayloadKind.SoundKitV2: {
      if (!looksLikeSoundKit(group.payload)) throw new Aep1Error('AEP1 SoundKit group does not start with a SoundKit header');
      let offset = 0;
      return splitSoundKit(group.payload).map((packet) => {
        const unit = stamp(soundKitUnit(packet), offset);
        offset += unit.frames;
        return unit;
      });
    }
    case AudioPayloadKind.Pcm: {
      const pcm = pcmFormatOf(group.sampleFormat);
      if (!pcm) throw new Aep1Error('AEP1 PCM group does not declare its sample format');
      return [stamp({ codec: 'pcm', pcm, sampleRate: group.sampleRate, channels: group.channelCount, frames: group.frameCount, data: group.payload }, 0)];
    }
    case AudioPayloadKind.Opus:
      return [stamp({ codec: 'opus', sampleRate: group.sampleRate, channels: group.channelCount, frames: group.frameCount, data: group.payload }, 0)];
    case AudioPayloadKind.Flac:
      return [stamp({ codec: 'flac', sampleRate: group.sampleRate, channels: group.channelCount, frames: group.frameCount, data: group.payload }, 0)];
  }
}
