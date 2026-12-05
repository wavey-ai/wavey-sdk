import { describe, expect, it } from 'vitest';
import {
  decodeSoundKitHeader,
  encodeSoundKit,
  looksLikeSoundKit,
  SoundKitEncoding,
  soundKitUnit,
  splitSoundKit,
} from '../src/media/soundkit';
import { opaqueUnits } from '../src/media/opaque';
import { flacDescription, flacFrameBlockSize } from '../src/media/flac';
import { concat, s24le, soundKitPcmPart } from './helpers/media';

describe('SoundKit v2 framing', () => {
  it('round-trips a header with PTS and CRC (the 16-byte Opus lane header plus CRC)', () => {
    const payload = new Uint8Array(40).fill(7);
    const packet = encodeSoundKit({ encoding: SoundKitEncoding.Opus, sampleRate: 48000, channels: 2, frameCount: 48, pts: 4800n, crc: true, payload });
    expect(packet[0]).toBe(0xae);
    expect(looksLikeSoundKit(packet)).toBe(true);
    const h = decodeSoundKitHeader(packet);
    expect(h).toMatchObject({ encoding: SoundKitEncoding.Opus, sampleRate: 48000, channels: 2, frameCount: 48, payloadSize: 40, pts: 4800n, headerBytes: 20 });
    const [p] = splitSoundKit(packet);
    expect(p?.payload).toEqual(payload);
    expect(soundKitUnit(p!)).toMatchObject({ codec: 'opus', frames: 48, ptsSamples: 4800, channels: 2 });
  });

  it('splits back-to-back packets (a tail batch of parts)', () => {
    const batch = concat(soundKitPcmPart(10), soundKitPcmPart(11), soundKitPcmPart(12));
    const units = splitSoundKit(batch).map(soundKitUnit);
    expect(units.map((u) => u.ptsSamples)).toEqual([480, 528, 576]);
    expect(units.every((u) => u.codec === 'pcm' && u.pcm?.bits === 24 && !u.pcm.float)).toBe(true);
  });

  it('detects a corrupt payload by its CRC-32', () => {
    const part = soundKitPcmPart(1);
    part[part.length - 1] = (part[part.length - 1] ?? 0) ^ 0xff;
    expect(() => splitSoundKit(part)).toThrow(/CRC/);
    expect(splitSoundKit(part, { verifyCrc: false })).toHaveLength(1);
  });

  it('refuses a truncated packet', () => {
    expect(() => splitSoundKit(soundKitPcmPart(1).subarray(0, 30))).toThrow(/truncated/);
  });

  it('uses extended sizes past 65534 bytes or frames', () => {
    const payload = new Uint8Array(70000);
    const packet = encodeSoundKit({ encoding: SoundKitEncoding.PcmSigned, sampleRate: 48000, channels: 1, bitsPerSample: 16, frameCount: 35000, payload });
    const h = decodeSoundKitHeader(packet);
    expect(h).toMatchObject({ payloadSize: 70000, frameCount: 35000, headerBytes: 16 });
  });

  it('marks encrypted packets so the decoder can refuse them clearly', () => {
    const packet = encodeSoundKit({ encoding: SoundKitEncoding.Opus, sampleRate: 48000, channels: 2, frameCount: 48, encrypted: true, payload: new Uint8Array(4) });
    expect(soundKitUnit(splitSoundKit(packet)[0]!).encrypted).toBe(true);
  });
});

describe('opaque parts', () => {
  const hints = { codec: 'pcm' as const, channels: 2, sampleRate: 48000, frameSamples: 48 };

  it('reads SoundKit framing when present', () => {
    const units = opaqueUnits(soundKitPcmPart(5), hints, 999);
    expect(units).toHaveLength(1);
    expect(units[0]?.ptsSamples).toBe(240); // SoundKit PTS wins over the sequence-derived one
  });

  it('reads bare S24LE PCM from the stream description, dated by part sequence', () => {
    const units = opaqueUnits(s24le(48, 2, () => 0.5), hints, 4800);
    expect(units[0]).toMatchObject({ codec: 'pcm', frames: 48, ptsSamples: 4800 });
  });

  it('refuses bare PCM that is not whole frames', () => {
    expect(() => opaqueUnits(new Uint8Array(7), hints)).toThrow(/whole/);
  });

  it('reads a bare FLAC frame and its block size', () => {
    // sync 0xFFF8, block size code 6 (8-bit size-1 after the coded number), rate/channel bytes, coded number 0x00, size-1 = 47
    const frame = new Uint8Array([0xff, 0xf8, 0x69, 0x18, 0x00, 47, 0x00, 0x00]);
    expect(flacFrameBlockSize(frame)).toBe(48);
    const units = opaqueUnits(frame, { ...hints, codec: 'flac' });
    expect(units[0]).toMatchObject({ codec: 'flac', frames: 48 });
  });

  it('treats a bare Opus packet as one producer frame', () => {
    expect(opaqueUnits(new Uint8Array([0xfc, 1, 2]), { ...hints, codec: 'opus-custom' })[0]).toMatchObject({ codec: 'opus', frames: 48 });
  });
});

describe('FLAC STREAMINFO for WebCodecs', () => {
  it('encodes rate, channels and bits', () => {
    const d = flacDescription({ sampleRate: 48000, channels: 2, bitsPerSample: 24 });
    expect(new TextDecoder().decode(d.subarray(0, 4))).toBe('fLaC');
    expect(d[4]).toBe(0x80);
    expect(d[7]).toBe(34);
    const si = d.subarray(8);
    const rate = (si[10]! << 12) | (si[11]! << 4) | (si[12]! >> 4);
    const channels = ((si[12]! >> 1) & 0x7) + 1;
    const bits = (((si[12]! & 1) << 4) | (si[13]! >> 4)) + 1;
    expect({ rate, channels, bits }).toEqual({ rate: 48000, channels: 2, bits: 24 });
  });
});
