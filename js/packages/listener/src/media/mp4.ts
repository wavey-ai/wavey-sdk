// The fMP4 the Needletail contributor boxes for LL-HLS audio: an init with
// one audio track (ipcm/fpcm PCM, fLaC FLAC or Opus) and media parts of one
// or more moof+mdat pairs (a tail batch concatenates several parts).

import { concatBytes, fourcc, view } from '../bytes';
import type { AudioUnit, PcmFormat } from './unit';

export interface Box {
  type: string;
  /** Offset of the box header in the buffer. */
  start: number;
  /** Offset of the box payload (after size/type/largesize). */
  body: number;
  end: number;
}

const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'moof', 'traf', 'mvex', 'edts', 'dinf']);

export function readBoxes(bytes: Uint8Array, start = 0, end = bytes.length): Box[] {
  const dv = view(bytes);
  const boxes: Box[] = [];
  let at = start;
  while (at + 8 <= end) {
    let size = dv.getUint32(at, false);
    const type = fourcc(bytes, at + 4);
    let body = at + 8;
    if (size === 1) {
      if (at + 16 > end) break;
      const large = dv.getBigUint64(at + 8, false);
      if (large > BigInt(end - at)) break;
      size = Number(large);
      body = at + 16;
    } else if (size === 0) {
      size = end - at;
    }
    if (size < body - at || at + size > end) break;
    boxes.push({ type, start: at, body, end: at + size });
    at += size;
  }
  return boxes;
}

/** Depth-first search for the first box of `type` under the container path. */
export function findBox(bytes: Uint8Array, type: string, start = 0, end = bytes.length): Box | undefined {
  for (const box of readBoxes(bytes, start, end)) {
    if (box.type === type) return box;
    if (CONTAINERS.has(box.type)) {
      const inner = findBox(bytes, type, box.body, box.end);
      if (inner) return inner;
    }
  }
  return undefined;
}

export type InitCodec =
  | { codec: 'pcm'; pcm: PcmFormat }
  | { codec: 'flac'; /** WebCodecs description: "fLaC" + metadata blocks. */ description: Uint8Array }
  | { codec: 'opus'; /** WebCodecs description: an OpusHead built from dOps. */ description: Uint8Array; preSkip: number };

export type Mp4Init = InitCodec & {
  timescale: number;
  sampleRate: number;
  channels: number;
  sampleEntry: string;
};

export class Mp4Error extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Mp4Error';
  }
}

export function parseInit(bytes: Uint8Array): Mp4Init {
  const dv = view(bytes);
  const mdhd = findBox(bytes, 'mdhd');
  let timescale = 0;
  if (mdhd) {
    const version = bytes[mdhd.body] ?? 0;
    timescale = dv.getUint32(mdhd.body + (version === 1 ? 20 : 12), false);
  }
  const stsd = findBox(bytes, 'stsd');
  if (!stsd) throw new Mp4Error('init has no sample description (stsd)');
  const [entry] = readBoxes(bytes, stsd.body + 8, stsd.end);
  if (!entry) throw new Mp4Error('init has an empty sample description');
  // AudioSampleEntry: 6 reserved, data_reference_index, 8 reserved, channelcount,
  // samplesize, pre_defined, reserved, samplerate (16.16), then child boxes.
  const fields = entry.body;
  if (entry.end - fields < 28) throw new Mp4Error('audio sample entry is truncated');
  const channels = dv.getUint16(fields + 16, false);
  const sampleSize = dv.getUint16(fields + 18, false);
  const rate = dv.getUint32(fields + 24, false) >>> 16;
  const children = readBoxes(bytes, fields + 28, entry.end);
  const child = (type: string) => children.find((b) => b.type === type);
  const common = { timescale: timescale || rate, sampleRate: rate, channels, sampleEntry: entry.type };

  switch (entry.type) {
    case 'ipcm':
    case 'fpcm': {
      const pcmC = child('pcmC');
      // pcmC: FullBox(4) format_flags(1; bit 0 = little endian) PCM_sample_size(1)
      const littleEndian = pcmC ? ((bytes[pcmC.body + 4] ?? 0) & 1) === 1 : false;
      const bits = pcmC ? (bytes[pcmC.body + 5] ?? sampleSize) : sampleSize;
      if (bits !== 16 && bits !== 24 && bits !== 32) throw new Mp4Error(`PCM sample size ${bits} is not supported`);
      if (entry.type === 'fpcm' && bits !== 32) throw new Mp4Error('only 32-bit float PCM is supported');
      return { ...common, codec: 'pcm', pcm: { float: entry.type === 'fpcm', bits, bigEndian: !littleEndian } };
    }
    case 'fLaC': {
      const dfLa = child('dfLa');
      if (!dfLa) throw new Mp4Error('FLAC sample entry has no dfLa box');
      const blocks = bytes.subarray(dfLa.body + 4, dfLa.end);
      return { ...common, codec: 'flac', description: concatBytes([new TextEncoder().encode('fLaC'), blocks]) };
    }
    case 'Opus': {
      const dOps = child('dOps');
      if (!dOps) throw new Mp4Error('Opus sample entry has no dOps box');
      return { ...common, codec: 'opus', ...opusHeadFromDops(bytes.subarray(dOps.body, dOps.end)) };
    }
    default:
      throw new Mp4Error(`sample entry ${entry.type} is not an audio codec this listener plays`);
  }
}

/** dOps (big endian, version 0) to the OpusHead (little endian) WebCodecs takes as description. */
export function opusHeadFromDops(dops: Uint8Array): { description: Uint8Array; preSkip: number } {
  if (dops.length < 11) throw new Mp4Error('dOps is truncated');
  const dv = view(dops);
  const channels = dops[1] ?? 0;
  const preSkip = dv.getUint16(2, false);
  const inputRate = dv.getUint32(4, false);
  const gain = dv.getInt16(8, false);
  const family = dops[10] ?? 0;
  const mapping = family === 0 ? new Uint8Array(0) : dops.subarray(11);
  const head = new Uint8Array(19 + mapping.length);
  const hv = view(head);
  head.set(new TextEncoder().encode('OpusHead'), 0);
  head[8] = 1;
  head[9] = channels;
  hv.setUint16(10, preSkip, true);
  hv.setUint32(12, inputRate, true);
  hv.setInt16(16, gain, true);
  head[18] = family;
  head.set(mapping, 19);
  return { description: head, preSkip };
}

export interface Mp4Sample {
  /** Decode time in the track's timescale. */
  dts: number;
  duration: number;
  data: Uint8Array;
}

/** Every sample of every moof+mdat pair in a media part (or a batch of parts). */
export function demuxFragments(bytes: Uint8Array, defaultDuration = 0): Mp4Sample[] {
  const dv = view(bytes);
  const samples: Mp4Sample[] = [];
  for (const moof of readBoxes(bytes).filter((b) => b.type === 'moof')) {
    for (const traf of readBoxes(bytes, moof.body, moof.end).filter((b) => b.type === 'traf')) {
      const inner = readBoxes(bytes, traf.body, traf.end);
      const tfhd = inner.find((b) => b.type === 'tfhd');
      if (!tfhd) throw new Mp4Error('traf has no tfhd');
      const tfhdFlags = dv.getUint32(tfhd.body, false) & 0xffffff;
      let at = tfhd.body + 8; // version/flags, track_ID
      let base = moof.start;
      if (tfhdFlags & 0x1) {
        base = Number(dv.getBigUint64(at, false));
        at += 8;
      }
      if (tfhdFlags & 0x2) at += 4;
      let sampleDuration = defaultDuration;
      if (tfhdFlags & 0x8) {
        sampleDuration = dv.getUint32(at, false);
        at += 4;
      }
      let sampleSize = 0;
      if (tfhdFlags & 0x10) sampleSize = dv.getUint32(at, false);

      const tfdt = inner.find((b) => b.type === 'tfdt');
      let dts = 0;
      if (tfdt) {
        dts = (bytes[tfdt.body] ?? 0) === 1 ? Number(dv.getBigUint64(tfdt.body + 4, false)) : dv.getUint32(tfdt.body + 4, false);
      }
      for (const trun of inner.filter((b) => b.type === 'trun')) {
        const flags = dv.getUint32(trun.body, false) & 0xffffff;
        const count = dv.getUint32(trun.body + 4, false);
        let p = trun.body + 8;
        let offset = base;
        if (flags & 0x1) {
          offset = base + dv.getInt32(p, false);
          p += 4;
        }
        if (flags & 0x4) p += 4;
        for (let i = 0; i < count; i += 1) {
          let duration = sampleDuration;
          let size = sampleSize;
          if (flags & 0x100) {
            duration = dv.getUint32(p, false);
            p += 4;
          }
          if (flags & 0x200) {
            size = dv.getUint32(p, false);
            p += 4;
          }
          if (flags & 0x400) p += 4;
          if (flags & 0x800) p += 4;
          if (offset + size > bytes.length) throw new Mp4Error('sample runs past the end of the part');
          samples.push({ dts, duration, data: bytes.subarray(offset, offset + size) });
          offset += size;
          dts += duration;
        }
      }
    }
  }
  return samples;
}

/** The units of a media part, given its init. */
export function fragmentUnits(bytes: Uint8Array, init: Mp4Init): AudioUnit[] {
  const samples = demuxFragments(bytes);
  if (samples.length === 0) return [];
  const toRate = (t: number) => Math.round((t * init.sampleRate) / init.timescale);
  if (init.codec === 'pcm') {
    // PCM samples are contiguous runs of frames: decode the part as one unit.
    const data = concatBytes(samples.map((s) => s.data));
    const frameBytes = (init.pcm.bits / 8) * init.channels;
    return [
      {
        codec: 'pcm',
        pcm: init.pcm,
        sampleRate: init.sampleRate,
        channels: init.channels,
        frames: data.length / frameBytes,
        ptsSamples: toRate((samples[0] as Mp4Sample).dts),
        data,
      },
    ];
  }
  return samples.map((s) => ({
    codec: init.codec,
    sampleRate: init.sampleRate,
    channels: init.channels,
    frames: toRate(s.duration),
    ptsSamples: toRate(s.dts),
    data: s.data,
  }));
}
