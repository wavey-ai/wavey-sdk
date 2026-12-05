// FLAC frames carried without a stream header (opaque SoundKit FLAC, AEP1
// FLAC groups) need a STREAMINFO for WebCodecs. Build one from what the
// SoundKit header or the listen response says.

export function flacDescription(init: { sampleRate: number; channels: number; bitsPerSample: number }): Uint8Array {
  const { sampleRate, channels, bitsPerSample } = init;
  if (channels < 1 || channels > 8) throw new Error(`FLAC carries 1 to 8 channels, not ${channels}`);
  if (bitsPerSample < 4 || bitsPerSample > 32) throw new Error(`FLAC carries 4 to 32 bits, not ${bitsPerSample}`);
  const out = new Uint8Array(4 + 4 + 34);
  out.set([0x66, 0x4c, 0x61, 0x43], 0); // "fLaC"
  out[4] = 0x80; // last metadata block, type 0 (STREAMINFO)
  out[7] = 34;
  const si = out.subarray(8);
  // Block sizes: 16 to 65535 (unknown fixed size), frame sizes unknown (0).
  si[0] = 0x00;
  si[1] = 0x10;
  si[2] = 0xff;
  si[3] = 0xff;
  // sample rate (20) | channels-1 (3) | bps-1 (5) | total samples (36) = 64 bits at byte 10.
  const packed =
    (BigInt(sampleRate) << 44n) | (BigInt(channels - 1) << 41n) | (BigInt(bitsPerSample - 1) << 36n);
  for (let i = 0; i < 8; i += 1) si[10 + i] = Number((packed >> BigInt(56 - i * 8)) & 0xffn);
  // MD5 left zero: unknown.
  return out;
}

/** Whether bytes start with a FLAC frame sync code (14 bits of 1, then 0, then the blocking bit). */
export function isFlacFrame(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xfe) === 0xf8;
}

/** Samples in a FLAC frame, read from its header; undefined if the header is not readable. */
export function flacFrameBlockSize(bytes: Uint8Array): number | undefined {
  if (!isFlacFrame(bytes) || bytes.length < 5) return undefined;
  const code = (bytes[2] ?? 0) >>> 4;
  if (code === 1) return 192;
  if (code >= 2 && code <= 5) return 576 << (code - 2);
  if (code >= 8) return 256 << (code - 8);
  if (code !== 6 && code !== 7) return undefined;
  // Skip the UTF-8-style coded frame or sample number after the 4 fixed bytes.
  const lead = bytes[4] ?? 0;
  let extra = 0;
  if (lead >= 0xfe) extra = 6;
  else if (lead >= 0xfc) extra = 5;
  else if (lead >= 0xf8) extra = 4;
  else if (lead >= 0xf0) extra = 3;
  else if (lead >= 0xe0) extra = 2;
  else if (lead >= 0xc0) extra = 1;
  const at = 5 + extra;
  if (code === 6) return bytes.length > at ? (bytes[at] ?? 0) + 1 : undefined;
  return bytes.length > at + 1 ? (((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0)) + 1 : undefined;
}
