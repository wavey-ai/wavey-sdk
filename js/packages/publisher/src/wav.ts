// Turns a WAV file into the interleaved raw S24LE the kit's sender loops
// (`--pcm-s24le-file`). Integer PCM (16, 24, 32 bit) and 32-bit float at
// 48 kHz only: Wavey does not resample here. Other formats: convert first,
// e.g. `ffmpeg -i in.mp3 -ar 48000 -f s24le out.s24le`.

export interface WavInfo {
  format: 'int' | 'float';
  bitsPerSample: number;
  channels: number;
  sampleRate: number;
  frames: number;
}

export class WavError extends Error {
  override readonly name = 'WavError';
}

function chunks(buf: Buffer): Map<string, Buffer> {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new WavError('not a RIFF/WAVE file');
  }
  const out = new Map<string, Buffer>();
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const end = Math.min(buf.length, off + 8 + size);
    if (!out.has(id)) out.set(id, buf.subarray(off + 8, end));
    off = off + 8 + size + (size % 2);
  }
  return out;
}

export function readWav(buf: Buffer): { info: WavInfo; data: Buffer } {
  const c = chunks(buf);
  const fmt = c.get('fmt ');
  const data = c.get('data');
  if (!fmt || fmt.length < 16) throw new WavError('missing fmt chunk');
  if (!data) throw new WavError('missing data chunk');
  let tag = fmt.readUInt16LE(0);
  const channels = fmt.readUInt16LE(2);
  const sampleRate = fmt.readUInt32LE(4);
  const bitsPerSample = fmt.readUInt16LE(14);
  if (tag === 0xfffe && fmt.length >= 40) tag = fmt.readUInt16LE(24); // WAVE_FORMAT_EXTENSIBLE: sub-format GUID
  let format: WavInfo['format'];
  if (tag === 1 && [16, 24, 32].includes(bitsPerSample)) format = 'int';
  else if (tag === 3 && bitsPerSample === 32) format = 'float';
  else throw new WavError(`unsupported WAV encoding (format ${tag}, ${bitsPerSample} bit): use 16/24/32-bit PCM or 32-bit float`);
  if (channels < 1) throw new WavError('WAV has no channels');
  const frameBytes = (bitsPerSample / 8) * channels;
  const frames = Math.floor(data.length / frameBytes);
  return { info: { format, bitsPerSample, channels, sampleRate, frames }, data: data.subarray(0, frames * frameBytes) };
}

/** Converts WAV bytes to raw interleaved S24LE. Requires 48 kHz. */
export function wavToS24le(buf: Buffer): { info: WavInfo; pcm: Buffer } {
  const { info, data } = readWav(buf);
  if (info.sampleRate !== 48_000) {
    throw new WavError(`WAV is ${info.sampleRate} Hz; Wavey streams run at 48000 Hz (resample first, e.g. ffmpeg -ar 48000)`);
  }
  if (info.frames === 0) throw new WavError('WAV has no audio');
  const samples = info.frames * info.channels;
  const out = Buffer.alloc(samples * 3);
  const bytes = info.bitsPerSample / 8;
  for (let i = 0; i < samples; i++) {
    let v: number;
    const o = i * bytes;
    if (info.format === 'float') {
      const f = Math.max(-1, Math.min(1, data.readFloatLE(o)));
      v = Math.round(f * 8_388_607);
    } else if (bytes === 2) v = data.readInt16LE(o) * 256;
    else if (bytes === 3) v = data.readIntLE(o, 3);
    else v = data.readInt32LE(o) >> 8;
    out.writeIntLE(v, i * 3, 3);
  }
  return { info, pcm: out };
}
