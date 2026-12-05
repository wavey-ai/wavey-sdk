// Byte and text encodings that behave the same in Workers, Node 20+ and
// browsers. No Buffer, no atob/btoa (they work on Latin-1 strings, which
// makes binary handling easy to get wrong).

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

const DECODE: Record<string, number> = {};
for (let i = 0; i < 64; i++) {
  DECODE[B64[i] as string] = i;
  DECODE[B64URL[i] as string] = i;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });

/** UTF-8 bytes (backed by a plain ArrayBuffer, as WebCrypto wants). */
export function utf8Encode(text: string): Uint8Array<ArrayBuffer> {
  return encoder.encode(text) as Uint8Array<ArrayBuffer>;
}

/** Decodes UTF-8; throws on invalid sequences. */
export function utf8Decode(bytes: Uint8Array): string {
  return decoder.decode(bytes);
}

function encodeWith(bytes: Uint8Array, alphabet: string, pad: boolean): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = ((bytes[i] as number) << 16) | ((bytes[i + 1] as number) << 8) | (bytes[i + 2] as number);
    out += alphabet[(n >> 18) & 63]! + alphabet[(n >> 12) & 63]! + alphabet[(n >> 6) & 63]! + alphabet[n & 63]!;
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = (bytes[i] as number) << 16;
    out += alphabet[(n >> 18) & 63]! + alphabet[(n >> 12) & 63]!;
    if (pad) out += '==';
  } else if (rest === 2) {
    const n = ((bytes[i] as number) << 16) | ((bytes[i + 1] as number) << 8);
    out += alphabet[(n >> 18) & 63]! + alphabet[(n >> 12) & 63]! + alphabet[(n >> 6) & 63]!;
    if (pad) out += '=';
  }
  return out;
}

/** Standard base64 with padding (RFC 4648 section 4). */
export function base64Encode(bytes: Uint8Array): string {
  return encodeWith(bytes, B64, true);
}

/** base64url without padding (RFC 4648 section 5), as used in JWTs. */
export function base64UrlEncode(bytes: Uint8Array): string {
  return encodeWith(bytes, B64URL, false);
}

/**
 * Decodes base64 or base64url, with or without padding. Throws on any
 * character outside the alphabets or an impossible length.
 */
export function base64Decode(text: string): Uint8Array<ArrayBuffer> {
  const s = text.replace(/=+$/, '');
  if (s.length % 4 === 1) throw new Error('invalid base64 length');
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let o = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < s.length; i++) {
    const v = DECODE[s[i] as string];
    if (v === undefined) throw new Error('invalid base64 character');
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 0xff;
    }
  }
  return out;
}

export const base64UrlDecode = base64Decode;

export function base64UrlEncodeText(text: string): string {
  return base64UrlEncode(utf8Encode(text));
}

export function base64UrlDecodeText(text: string): string {
  return utf8Decode(base64Decode(text));
}

/** Compares two byte arrays in time that depends only on their lengths. */
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] as number) ^ (b[i] as number);
  return diff === 0;
}

/** SHA-256 of a string (UTF-8) or bytes, as standard base64. */
export async function sha256Base64(data: string | Uint8Array<ArrayBuffer>): Promise<string> {
  const bytes = typeof data === 'string' ? utf8Encode(data) : data;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return base64Encode(new Uint8Array(digest));
}

/** SHA-256 as lowercase hex (for storing hashes of agent keys, enrolment tokens). */
export async function sha256Hex(data: string | Uint8Array<ArrayBuffer>): Promise<string> {
  const bytes = typeof data === 'string' ? utf8Encode(data) : data;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  let out = '';
  for (const b of digest) out += b.toString(16).padStart(2, '0');
  return out;
}
