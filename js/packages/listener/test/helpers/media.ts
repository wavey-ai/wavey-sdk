// Builders for test media: SoundKit PCM parts, Needletail-style playlists, fMP4 boxes.

import { encodeSoundKit, SoundKitEncoding } from '../../src/media/soundkit';

/** Interleaved S24LE PCM: channel c of frame f holds value(f, c). */
export function s24le(frames: number, channels: number, value: (f: number, c: number) => number): Uint8Array {
  const out = new Uint8Array(frames * channels * 3);
  let at = 0;
  for (let f = 0; f < frames; f += 1) {
    for (let c = 0; c < channels; c += 1) {
      let v = Math.round(value(f, c) * 0x7fffff);
      if (v < 0) v += 0x1000000;
      out[at] = v & 0xff;
      out[at + 1] = (v >> 8) & 0xff;
      out[at + 2] = (v >> 16) & 0xff;
      at += 3;
    }
  }
  return out;
}

/** One 1 ms SoundKit PCM part (48 frames, stereo, S24), sample value = part index / 1000. */
export function soundKitPcmPart(index: number, { pts = true, frames = 48 } = {}): Uint8Array {
  return encodeSoundKit({
    encoding: SoundKitEncoding.PcmSigned,
    sampleRate: 48000,
    channels: 2,
    bitsPerSample: 24,
    frameCount: frames,
    ...(pts ? { pts: BigInt(index * frames) } : {}),
    crc: true,
    payload: s24le(frames, 2, () => (index % 1000) / 1000),
  });
}

/** A playlist in the form av-mesh renders for an opaque stream (1 ms parts, 1000 parts per 1 s segment). */
export function needletailPlaylist(opts: {
  first: number;
  last: number;
  partsPerSegment?: number;
  pdtMs?: number;
  gaps?: number[];
  ext?: string;
  map?: boolean;
}): string {
  const pps = opts.partsPerSegment ?? 1000;
  const ext = opts.ext ?? 'bin';
  const firstSegment = Math.floor(opts.first / pps);
  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:10',
    '#EXT-X-TARGETDURATION:1',
    `#EXT-X-MEDIA-SEQUENCE:${firstSegment}`,
  ];
  if (opts.map) lines.push('#EXT-X-MAP:URI="init.mp4"');
  lines.push('#EXT-X-PART-INF:PART-TARGET=0.001', '#EXT-X-SERVER-CONTROL:CAN-BLOCK-RELOAD=YES,PART-HOLD-BACK=0.003,HOLD-BACK=3.000');
  if (opts.pdtMs !== undefined) lines.push(`#EXT-X-PROGRAM-DATE-TIME:${new Date(opts.pdtMs).toISOString()}`);
  for (let seq = firstSegment * pps; seq <= opts.last; seq += 1) {
    if (seq >= opts.first) {
      const gap = opts.gaps?.includes(seq) ? ',GAP=YES' : '';
      lines.push(`#EXT-X-PART:DURATION=0.001,URI="part${seq}.${ext}"${gap}`);
    }
    if ((seq + 1) % pps === 0) {
      const listed = Math.min(pps, seq - Math.max(opts.first, Math.floor(seq / pps) * pps) + 1);
      lines.push(`#EXTINF:${(listed / 1000).toFixed(3)},`, `seg${Math.floor(seq / pps)}.${ext}`);
    }
  }
  lines.push(`#EXT-X-PRELOAD-HINT:TYPE=PART,URI="part${opts.last + 1}.${ext}"`);
  return lines.join('\n') + '\n';
}

// ---- fMP4 ----

export function box(type: string, ...children: Uint8Array[]): Uint8Array {
  const length = 8 + children.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(length);
  new DataView(out.buffer).setUint32(0, length, false);
  out.set(new TextEncoder().encode(type), 4);
  let at = 8;
  for (const c of children) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

export function bytes(...values: number[]): Uint8Array {
  return new Uint8Array(values);
}

export function u32(v: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, v, false);
  return out;
}

export function u16(v: number): Uint8Array {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, v, false);
  return out;
}

export function audioSampleEntry(type: string, channels: number, sampleSize: number, rate: number, ...children: Uint8Array[]): Uint8Array {
  const fields = new Uint8Array(28);
  const dv = new DataView(fields.buffer);
  dv.setUint16(6, 1, false); // data_reference_index
  dv.setUint16(16, channels, false);
  dv.setUint16(18, sampleSize, false);
  dv.setUint32(24, rate * 65536, false);
  return box(type, fields, ...children);
}

export function initSegment(entry: Uint8Array, timescale = 48000): Uint8Array {
  const mdhd = box('mdhd', bytes(0, 0, 0, 0), u32(0), u32(0), u32(timescale), u32(0), bytes(0x55, 0xc4, 0, 0));
  const stsd = box('stsd', bytes(0, 0, 0, 0), u32(1), entry);
  return concat(box('ftyp', new TextEncoder().encode('iso6'), u32(0)), box('moov', box('trak', box('mdia', mdhd, box('minf', box('stbl', stsd))))));
}

/** One moof+mdat with the given samples (sizes and durations in trun), base-is-moof. */
export function fragment(dts: number, samples: { data: Uint8Array; duration: number }[]): Uint8Array {
  const entries = samples.flatMap((s) => [u32(s.duration), u32(s.data.length)]);
  const trunBody = (offset: number) => concat(bytes(0, 0, 0x03, 0x01), u32(samples.length), u32(offset), ...entries);
  const tfhd = box('tfhd', bytes(0, 0x02, 0, 0), u32(1));
  const tfdt = box('tfdt', bytes(1, 0, 0, 0), u32(0), u32(dts));
  const build = (offset: number) => box('moof', box('mfhd', bytes(0, 0, 0, 0), u32(1)), box('traf', tfhd, tfdt, box('trun', trunBody(offset))));
  const moofLen = build(0).length;
  const moof = build(moofLen + 8);
  return concat(moof, box('mdat', ...samples.map((s) => s.data)));
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
