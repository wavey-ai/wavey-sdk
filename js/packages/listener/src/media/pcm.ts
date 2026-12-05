// Interleaved integer or float PCM to planar Float32 (what Web Audio plays).

import { view } from '../bytes';
import type { PcmFormat } from './unit';

export function pcmBytesPerFrame(format: PcmFormat, channels: number): number {
  return (format.bits / 8) * channels;
}

export function decodePcm(data: Uint8Array, format: PcmFormat, channels: number): Float32Array[] {
  const bytesPerSample = format.bits / 8;
  const frameBytes = bytesPerSample * channels;
  if (channels < 1 || data.length % frameBytes !== 0) {
    throw new Error(`PCM payload of ${data.length} bytes is not whole ${channels}-channel ${format.bits}-bit frames`);
  }
  const frames = data.length / frameBytes;
  const out = Array.from({ length: channels }, () => new Float32Array(frames));
  const dv = view(data);
  const little = !format.bigEndian;
  let at = 0;
  for (let frame = 0; frame < frames; frame += 1) {
    for (let channel = 0; channel < channels; channel += 1) {
      let sample: number;
      if (format.float) {
        sample = dv.getFloat32(at, little);
      } else if (format.bits === 16) {
        sample = dv.getInt16(at, little) / 0x8000;
      } else if (format.bits === 24) {
        const b0 = data[at] ?? 0;
        const b1 = data[at + 1] ?? 0;
        const b2 = data[at + 2] ?? 0;
        let v = little ? b0 | (b1 << 8) | (b2 << 16) : b2 | (b1 << 8) | (b0 << 16);
        if (v & 0x800000) v |= ~0xffffff;
        sample = v / 0x800000;
      } else {
        sample = dv.getInt32(at, little) / 0x80000000;
      }
      (out[channel] as Float32Array)[frame] = sample;
      at += bytesPerSample;
    }
  }
  return out;
}

/** Interleaved Int16 (as libopus and the SoundKit WASM decoder return) to planar Float32. */
export function deinterleaveInt16(input: Int16Array, channels: number, frames: number): Float32Array[] {
  if (input.length < frames * channels) throw new Error(`decoder returned ${input.length} samples, expected ${frames * channels}`);
  const out = Array.from({ length: channels }, () => new Float32Array(frames));
  for (let frame = 0; frame < frames; frame += 1) {
    for (let channel = 0; channel < channels; channel += 1) {
      (out[channel] as Float32Array)[frame] = (input[frame * channels + channel] ?? 0) / 0x8000;
    }
  }
  return out;
}
