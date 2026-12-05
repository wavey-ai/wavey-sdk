// A Linode token sealed to a Wavey-managed agent: the customer's browser (or
// the CLI) encrypts it to the agent's X25519 public key, so api.wavey.io
// stores and forwards only ciphertext it cannot open.
//
// ECIES over WebCrypto (browsers, Node 22+, Workers):
//   ephemeral X25519 key pair (e) and the agent's key (A)
//   shared  = X25519(e.private, A.public)            (all-zero refused)
//   key     = HKDF-SHA256(ikm = shared, salt = e.public || A.public,
//                         info = "wavey/linode-token/v1") -> AES-256-GCM
//   aad     = "wavey/linode-token/v1\norg=<org id>\nnonce=<nonce>\nkid=<key id>"
//   sealed  = "wls1.<kid>.<e.public>.<nonce>.<iv>.<ciphertext+tag>"   (base64url)
//
// The org id is not in the envelope: the agent opens with the org the
// connection belongs to (from the API, which set it from the signed-in
// user), so a sealed token copied into another org's connection does not
// open. The key id (first 16 bytes of SHA-256 of the agent's public key)
// names the key it was sealed to; a token sealed to another agent's key
// does not open either.

import { base64UrlDecode, base64UrlEncode, utf8Decode, utf8Encode } from './encoding';

export const SEALED_TOKEN_PREFIX = 'wls1';
const LABEL = 'wavey/linode-token/v1';
const NONCE_BYTES = 16;
const IV_BYTES = 12;
const KEY_BYTES = 32;
/** Longest sealed token the API stores (a Linode PAT is 64 characters). */
export const SEALED_TOKEN_MAX_LENGTH = 2048;

export class SealError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SealError';
  }
}

/** The agent's key pair: raw public key and PKCS#8 private key, base64url. */
export interface SealKeyPair {
  public_key: string;
  private_key: string;
  key_id: string;
}

export interface SealedTokenParts {
  kid: string;
  epk: Uint8Array<ArrayBuffer>;
  nonce: string;
  iv: Uint8Array<ArrayBuffer>;
  ct: Uint8Array<ArrayBuffer>;
}

/** CryptoKeyPair, named locally: not every runtime's typings (Node without DOM) declare it. */
interface KeyPair {
  publicKey: CryptoKey;
  privateKey: CryptoKey;
}

function subtle(): SubtleCrypto {
  const s = (globalThis as { crypto?: Crypto }).crypto?.subtle;
  if (!s) throw new SealError('WebCrypto is not available here');
  return s;
}

/** The X25519 derive parameters (typed loosely: DOM and Workers typings name the field differently). */
function x25519Params(publicKey: CryptoKey): Parameters<SubtleCrypto['deriveBits']>[0] {
  return { name: 'X25519', public: publicKey } as unknown as Parameters<SubtleCrypto['deriveBits']>[0];
}

async function exportBytes(format: 'raw' | 'pkcs8', key: CryptoKey): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array((await subtle().exportKey(format, key)) as ArrayBuffer);
}

function random(n: number): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

function decode(part: string, what: string, bytes?: number): Uint8Array<ArrayBuffer> {
  let out: Uint8Array<ArrayBuffer>;
  try {
    out = base64UrlDecode(part);
  } catch {
    throw new SealError(`sealed token: ${what} is not base64url`);
  }
  if (bytes !== undefined && out.length !== bytes) throw new SealError(`sealed token: ${what} must be ${bytes} bytes`);
  return out;
}

/**
 * Whether this runtime's WebCrypto does X25519 (current Chromium, Firefox and
 * Safari, Node 22+, Workers). A page shows a fallback message when it does not.
 */
export async function x25519Available(): Promise<boolean> {
  try {
    const k = (await subtle().generateKey({ name: 'X25519' }, false, ['deriveBits'])) as unknown as KeyPair;
    return !!k.publicKey;
  } catch {
    return false;
  }
}

/** The key id of a public key: base64url of the first 16 bytes of SHA-256(raw public key). */
export async function sealKeyId(publicKey: string): Promise<string> {
  const raw = decode(publicKey, 'public key', KEY_BYTES);
  const h = new Uint8Array(await subtle().digest('SHA-256', raw));
  return base64UrlEncode(h.slice(0, 16));
}

/** A new X25519 key pair for a managed agent. */
export async function generateSealKeyPair(): Promise<SealKeyPair> {
  const k = (await subtle().generateKey({ name: 'X25519' }, true, ['deriveBits'])) as unknown as KeyPair;
  const pub = base64UrlEncode(await exportBytes('raw', k.publicKey));
  const priv = base64UrlEncode(await exportBytes('pkcs8', k.privateKey));
  return { public_key: pub, private_key: priv, key_id: await sealKeyId(pub) };
}

/** Splits a sealed token without opening it (the API checks its shape and key id). */
export function parseSealedToken(sealed: unknown): SealedTokenParts | null {
  if (typeof sealed !== 'string' || sealed.length > SEALED_TOKEN_MAX_LENGTH) return null;
  const parts = sealed.split('.');
  if (parts.length !== 6 || parts[0] !== SEALED_TOKEN_PREFIX) return null;
  const [, kid, epk, nonce, iv, ct] = parts as [string, string, string, string, string, string];
  try {
    if (decode(kid, 'key id').length !== 16) return null;
    if (decode(nonce, 'nonce').length !== NONCE_BYTES) return null;
    const out: SealedTokenParts = { kid, epk: decode(epk, 'ephemeral key', KEY_BYTES), nonce, iv: decode(iv, 'iv', IV_BYTES), ct: decode(ct, 'ciphertext') };
    if (out.ct.length < 17) return null;
    return out;
  } catch {
    return null;
  }
}

export function isSealedToken(value: unknown): value is string {
  return parseSealedToken(value) !== null;
}

/** The additional data a sealed token is bound to. */
export function sealedTokenAad(orgId: string, nonce: string, kid: string): Uint8Array<ArrayBuffer> {
  return utf8Encode(`${LABEL}\norg=${orgId}\nnonce=${nonce}\nkid=${kid}`);
}

async function aesKey(shared: ArrayBuffer, epk: Uint8Array<ArrayBuffer>, rpk: Uint8Array<ArrayBuffer>, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  const ikm = new Uint8Array(shared);
  if (ikm.every((b) => b === 0)) throw new SealError('X25519 produced an all-zero secret (a low-order key); refused');
  const salt = new Uint8Array(epk.length + rpk.length);
  salt.set(epk, 0);
  salt.set(rpk, epk.length);
  const base = await subtle().importKey('raw', ikm, 'HKDF', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: utf8Encode(LABEL) }, base, { name: 'AES-GCM', length: 256 }, false, [usage]);
}

/** A Linode token shape check before sealing: one line of printable characters (a PAT is 64 hex). */
export function linodeTokenProblem(token: string): string | null {
  const t = token.trim();
  if (t.length === 0) return 'paste a Linode personal access token';
  if (t.length < 20 || t.length > 512) return 'a Linode personal access token is 64 characters';
  if (/\s/.test(t) || /[^\x21-\x7e]/.test(t)) return 'the token has spaces or characters a Linode token does not have';
  return null;
}

/**
 * Seals `token` to the agent's public key for `orgId`. Runs in the browser
 * and in the CLI; the plaintext never leaves the caller.
 */
export async function sealLinodeToken(input: { publicKey: string; orgId: string; token: string }): Promise<string> {
  const token = input.token.trim();
  const problem = linodeTokenProblem(token);
  if (problem) throw new SealError(problem);
  if (!input.orgId) throw new SealError('an org id is required');
  const rpk = decode(input.publicKey, 'public key', KEY_BYTES);
  const kid = await sealKeyId(input.publicKey);
  const s = subtle();
  const recipient = await s.importKey('raw', rpk, { name: 'X25519' }, false, []);
  const eph = (await s.generateKey({ name: 'X25519' }, true, ['deriveBits'])) as unknown as KeyPair;
  const epk = await exportBytes('raw', eph.publicKey);
  const shared = await s.deriveBits(x25519Params(recipient), eph.privateKey, 256);
  const key = await aesKey(shared, epk, rpk, 'encrypt');
  const nonce = base64UrlEncode(random(NONCE_BYTES));
  const iv = random(IV_BYTES);
  const ct = new Uint8Array(await s.encrypt({ name: 'AES-GCM', iv, additionalData: sealedTokenAad(input.orgId, nonce, kid) }, key, utf8Encode(token)));
  return [SEALED_TOKEN_PREFIX, kid, base64UrlEncode(epk), nonce, base64UrlEncode(iv), base64UrlEncode(ct)].join('.');
}

/**
 * Opens a sealed token with the agent's private key, for the org the
 * connection belongs to. Throws SealError on any mismatch (another key,
 * another org, a changed byte).
 */
export async function openLinodeToken(input: { privateKey: string; publicKey: string; orgId: string; sealed: string }): Promise<string> {
  const p = parseSealedToken(input.sealed);
  if (!p) throw new SealError('not a sealed Linode token');
  const rpk = decode(input.publicKey, 'public key', KEY_BYTES);
  const kid = await sealKeyId(input.publicKey);
  if (p.kid !== kid) throw new SealError(`the token was sealed to key ${p.kid}, not this agent's key ${kid}; connect the Linode account again`);
  const s = subtle();
  let priv: CryptoKey;
  try {
    priv = await s.importKey('pkcs8', decode(input.privateKey, 'private key'), { name: 'X25519' }, false, ['deriveBits']);
  } catch {
    throw new SealError("the agent's private key cannot be read");
  }
  const epk = await s.importKey('raw', p.epk, { name: 'X25519' }, false, []);
  let shared: ArrayBuffer;
  try {
    shared = await s.deriveBits(x25519Params(epk), priv, 256);
  } catch {
    throw new SealError('the sealed token has an unusable ephemeral key');
  }
  const key = await aesKey(shared, p.epk, rpk, 'decrypt');
  try {
    const pt = await s.decrypt({ name: 'AES-GCM', iv: p.iv, additionalData: sealedTokenAad(input.orgId, p.nonce, p.kid) }, key, p.ct);
    return utf8Decode(new Uint8Array(pt));
  } catch {
    throw new SealError('the sealed token does not open for this org and key (changed, or sealed for another org)');
  }
}
