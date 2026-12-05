// Minimal HS256 JWT (RFC 7519) on WebCrypto only: works in Workers, Node 20+
// and browsers. Only HS256 is accepted; `alg: none` and every other
// algorithm are rejected before any key is touched.

import { base64UrlDecodeText, base64UrlEncode, base64UrlEncodeText, base64Decode, utf8Encode } from './encoding';
import { LIMITS } from './constants';

export interface JwtHeader {
  alg: 'HS256';
  typ?: 'JWT';
  kid?: string;
}

export type JwtPayload = Record<string, unknown>;

export type JwtErrorCode =
  | 'malformed'
  | 'unsupported_alg'
  | 'bad_signature'
  | 'expired'
  | 'not_yet_valid'
  | 'missing_exp'
  | 'invalid_claims'
  | 'unknown_key';

export class JwtError extends Error {
  readonly code: JwtErrorCode;
  constructor(code: JwtErrorCode, message: string) {
    super(message);
    this.name = 'JwtError';
    this.code = code;
  }
}

export interface VerifyJwtOptions {
  /** Current time in seconds (tests). Defaults to Date.now() / 1000. */
  nowS?: number;
  /** Clock skew allowed on nbf/exp, seconds. Default LIMITS.clockLeewayS. */
  leewayS?: number;
  /** Reject tokens with no `exp`. Default true. */
  requireExp?: boolean;
}

export interface DecodedJwt<T = JwtPayload> {
  header: JwtHeader;
  payload: T;
}

async function hmacKey(secret: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new TypeError('JWT secret must be a non-empty string');
  }
  return crypto.subtle.importKey(
    'raw',
    utf8Encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [usage],
  );
}

export function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/** Signs `payload` as an HS256 JWT. The secret's UTF-8 bytes are the HMAC key. */
export async function signJwt(
  payload: JwtPayload,
  secret: string,
  header: { kid?: string } = {},
): Promise<string> {
  const h: JwtHeader = { alg: 'HS256', typ: 'JWT', ...(header.kid ? { kid: header.kid } : {}) };
  const signingInput = `${base64UrlEncodeText(JSON.stringify(h))}.${base64UrlEncodeText(JSON.stringify(payload))}`;
  const key = await hmacKey(secret, 'sign');
  const sig = await crypto.subtle.sign('HMAC', key, utf8Encode(signingInput));
  return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;
}

/**
 * Splits and parses a JWT without checking its signature. Use only to find
 * which key signed it (`iss` / `kid`), then call verifyJwt.
 */
export function decodeJwt<T = JwtPayload>(token: string): DecodedJwt<T> {
  if (typeof token !== 'string') throw new JwtError('malformed', 'token is not a string');
  const parts = token.split('.');
  if (parts.length !== 3) throw new JwtError('malformed', 'token must have three parts');
  let header: unknown;
  let payload: unknown;
  try {
    header = JSON.parse(base64UrlDecodeText(parts[0] as string));
    payload = JSON.parse(base64UrlDecodeText(parts[1] as string));
  } catch {
    throw new JwtError('malformed', 'token header or payload is not base64url JSON');
  }
  if (!isObject(header) || !isObject(payload)) {
    throw new JwtError('malformed', 'token header and payload must be JSON objects');
  }
  if (header['alg'] !== 'HS256') {
    throw new JwtError('unsupported_alg', `unsupported alg ${String(header['alg'])}`);
  }
  return { header: header as unknown as JwtHeader, payload: payload as T };
}

/** Verifies signature, `nbf` and `exp`; returns the decoded token. */
export async function verifyJwt<T = JwtPayload>(
  token: string,
  secret: string,
  opts: VerifyJwtOptions = {},
): Promise<DecodedJwt<T>> {
  const decoded = decodeJwt<JwtPayload>(token);
  const [h, p, s] = token.split('.') as [string, string, string];
  let sig: Uint8Array<ArrayBuffer>;
  try {
    sig = base64Decode(s);
  } catch {
    throw new JwtError('malformed', 'signature is not base64url');
  }
  const key = await hmacKey(secret, 'verify');
  // crypto.subtle.verify compares in constant time.
  const ok = await crypto.subtle.verify('HMAC', key, sig, utf8Encode(`${h}.${p}`));
  if (!ok) throw new JwtError('bad_signature', 'signature does not match');

  const now = opts.nowS ?? nowSeconds();
  const leeway = opts.leewayS ?? LIMITS.clockLeewayS;
  const { exp, nbf } = decoded.payload;
  if (exp === undefined) {
    if (opts.requireExp ?? true) throw new JwtError('missing_exp', 'token has no exp');
  } else if (typeof exp !== 'number' || !Number.isFinite(exp)) {
    throw new JwtError('invalid_claims', 'exp must be a number');
  } else if (now - leeway >= exp) {
    throw new JwtError('expired', 'token has expired');
  }
  if (nbf !== undefined) {
    if (typeof nbf !== 'number' || !Number.isFinite(nbf)) {
      throw new JwtError('invalid_claims', 'nbf must be a number');
    }
    if (now + leeway < nbf) throw new JwtError('not_yet_valid', 'token is not valid yet');
  }
  return decoded as DecodedJwt<T>;
}

/** Reads a Bearer token from an Authorization header value; null if absent. */
export function bearerToken(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return m ? (m[1] as string) : null;
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
