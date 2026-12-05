import { describe, expect, it } from 'vitest';
import {
  AudioPayloadKind,
  AudioSampleFormat,
  encodeRepairDatagram,
  encodeSourceDatagram,
  epochPublishedUnixMs,
  parseAep1,
  subscriptionMessage,
  type Mae1Header,
} from '../src/aep1/datagram';
import { Aep1Receiver, groupUnits, type FecReceiver } from '../src/aep1/receiver';
import { encodeSoundKit, SoundKitEncoding } from '../src/media/soundkit';
import { s24le } from './helpers/media';

const SESSION = '1795521600000000000'; // 2026-11-24T12:00:00Z in Unix ns, as the Needletail sender sets it

function shard(over: Partial<Mae1Header> = {}): Omit<Mae1Header, 'payloadLen' | 'sourceIndex' | 'sourceCount'> {
  return {
    payloadKind: AudioPayloadKind.SoundKitV2,
    sampleFormat: AudioSampleFormat.Unspecified,
    flags: 0,
    sessionId: SESSION,
    configGeneration: 1,
    sampleRate: 48000,
    frameCount: 48,
    epochId: 100n,
    ptsSamples: 4800n,
    groupId: 0,
    groupIndex: 0,
    groupCount: 1,
    channelStart: 0,
    channelCount: 2,
    fragmentIndex: 0,
    fragmentCount: 1,
    payloadOffset: 0,
    groupPayloadLen: 0,
    ...over,
  };
}

function epoch(epochId: number, over: Partial<Mae1Header> = {}) {
  const payload = encodeSoundKit({
    encoding: SoundKitEncoding.PcmSigned,
    sampleRate: 48000,
    channels: 2,
    bitsPerSample: 24,
    frameCount: 48,
    crc: true,
    payload: s24le(48, 2, () => 0.25),
  });
  return encodeSourceDatagram({
    shard: shard({ epochId: BigInt(epochId), ptsSamples: BigInt(epochId * 48), groupPayloadLen: payload.length, ...over }),
    payload,
    symbolSize: 72 + payload.length + 3,
    blockId: epochId,
  });
}

describe('AEP1 datagrams', () => {
  it('parses a source datagram: RQD2 header, ESI, MAE1 shard, payload', () => {
    const d = parseAep1(epoch(100));
    expect(d.role).toBe('source');
    if (d.role !== 'source') return;
    expect(d.fec).toMatchObject({ blockId: 100, sourceSymbols: 1, flags: 1 });
    expect(d.esi).toBe(0);
    expect(d.shard).toMatchObject({ sessionId: SESSION, epochId: 100n, ptsSamples: 4800n, sampleRate: 48000, frameCount: 48, channelCount: 2 });
    expect(d.payload[0]).toBe(0xae); // SoundKit inside
  });

  it('checks the packet CRC-32', () => {
    const bytes = epoch(1);
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 1;
    expect(() => parseAep1(bytes)).toThrow(/CRC/);
  });

  it('accepts the 8-byte stream prefix of stream-prefixed WebTransport ingest', () => {
    const payload = new Uint8Array([1, 2, 3]);
    const bytes = encodeSourceDatagram({ shard: shard({ groupPayloadLen: 3 }), payload, symbolSize: 80, blockId: 1, streamPrefix: 3001n });
    const d = parseAep1(bytes);
    expect(d.streamPrefix).toBe(3001n);
  });

  it('parses repair datagrams and their session trailer', () => {
    const d = parseAep1(encodeRepairDatagram({ symbol: new Uint8Array(100), esi: 4, sourceCount: 4, blockId: 9, sessionId: SESSION }));
    expect(d).toMatchObject({ role: 'repair', esi: 4, sessionId: SESSION });
  });

  it('rejects non-AEP1 bytes', () => {
    expect(() => parseAep1(new TextEncoder().encode('hello world, not audio'))).toThrow(/AEP1/);
  });

  it('builds v2 and v1 subscriptions', () => {
    expect(new TextDecoder().decode(subscriptionMessage('42'))).toBe('WAVEY-AUDIO-EPOCH/2 42');
    expect(new TextDecoder().decode(subscriptionMessage())).toBe('WAVEY-AUDIO-EPOCH/1');
  });

  it('dates an epoch by the sender convention (session = start time in Unix ns)', () => {
    expect(epochPublishedUnixMs(SESSION, 48000n, 48000)).toBe(Date.UTC(2026, 10, 24, 12) + 1000);
    expect(epochPublishedUnixMs('7', 0n, 48000)).toBeUndefined();
  });
});

describe('AEP1 receiver (systematic path)', () => {
  it('emits one group per complete epoch and drops duplicates', () => {
    const r = new Aep1Receiver();
    expect(r.push(epoch(1))).toHaveLength(1);
    expect(r.push(epoch(1))).toHaveLength(0);
    expect(r.push(epoch(2))).toHaveLength(1);
    expect(r.counters).toMatchObject({ datagrams: 3, sourceDatagrams: 3, groups: 2 });
  });

  it('reassembles fragments in any order', () => {
    const payload = Uint8Array.from({ length: 10 }, (_, i) => i);
    const frag = (i: number, from: number, to: number) =>
      encodeSourceDatagram({
        shard: shard({ fragmentIndex: i, fragmentCount: 3, sourceIndex: i, sourceCount: 3, payloadOffset: from, groupPayloadLen: 10, payloadKind: AudioPayloadKind.Opus }),
        payload: payload.subarray(from, to),
        symbolSize: 80,
        blockId: 5,
      });
    const r = new Aep1Receiver();
    expect(r.push(frag(2, 8, 10))).toHaveLength(0);
    expect(r.push(frag(0, 0, 4))).toHaveLength(0);
    const [group] = r.push(frag(1, 4, 8));
    expect(Array.from(group!.payload)).toEqual(Array.from(payload));
  });

  it('keeps one session and one group', () => {
    const r = new Aep1Receiver({ sessionId: SESSION });
    expect(r.push(epoch(1, { sessionId: '99' }))).toHaveLength(0);
    expect(r.counters.otherSession).toBe(1);
    expect(r.push(epoch(1, { groupId: 0 }))).toHaveLength(1);
    expect(r.push(epoch(2, { groupId: 1, groupIndex: 1, groupCount: 2 }))).toHaveLength(0);
  });

  it('counts and drops repair datagrams when no FEC decoder is loaded', () => {
    const r = new Aep1Receiver();
    r.push(encodeRepairDatagram({ symbol: new Uint8Array(100), esi: 1, sourceCount: 1, blockId: 1 }));
    expect(r.counters).toMatchObject({ repairDatagrams: 1, repairIgnored: 1, groups: 0 });
  });

  it('hands every datagram to a FEC receiver when one is given', () => {
    const seen: number[] = [];
    const fec: FecReceiver = {
      pushDatagram: (d) => {
        seen.push(d.length);
        return [
          {
            sessionId: SESSION, epochId: '7', ptsSamples: '336', sampleRate: 48000, frameCount: 48, groupId: 0, groupCount: 1,
            channelStart: 0, channelCount: 1, payloadKind: 2, sampleFormat: 0, flags: 0, raptorqRecoveredFragments: 1,
            payload: new Uint8Array([1, 2, 3]),
          },
        ];
      },
    };
    const r = new Aep1Receiver({ fec });
    const groups = r.push(encodeRepairDatagram({ symbol: new Uint8Array(10), esi: 1, sourceCount: 1, blockId: 7 }));
    expect(seen).toHaveLength(1);
    expect(groups[0]).toMatchObject({ epochId: 7n, ptsSamples: 336n, recoveredFragments: 1 });
    expect(r.counters.recoveredFragments).toBe(1);
  });
});

describe('AEP1 groups to units', () => {
  it('splits SoundKit groups and dates them from the group PTS and session clock', () => {
    const r = new Aep1Receiver();
    const [group] = r.push(epoch(1000));
    const units = groupUnits(group!);
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ codec: 'pcm', frames: 48, ptsSamples: 48000 });
    expect(units[0]?.publishedUnixMs).toBe(Date.UTC(2026, 10, 24, 12) + 1000);
  });

  it('reads raw PCM groups by their declared sample format', () => {
    const units = groupUnits({
      sessionId: '1', epochId: 1n, ptsSamples: 48n, sampleRate: 48000, frameCount: 48, groupId: 0, groupCount: 1,
      channelStart: 0, channelCount: 2, payloadKind: AudioPayloadKind.Pcm, sampleFormat: AudioSampleFormat.S24Le, flags: 0,
      payload: s24le(48, 2, () => 0), recoveredFragments: 0,
    });
    expect(units[0]).toMatchObject({ codec: 'pcm', pcm: { bits: 24 }, ptsSamples: 48 });
    expect(units[0]?.publishedUnixMs).toBeUndefined();
  });
});
