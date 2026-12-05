// Wavey access tokens: HS256 JWTs signed with a project's API secret.
//
//   iss       API key id (WK...)            sub   identity (listener, publisher, service)
//   nbf, exp  validity window (default 6 h, max 24 h)
//   name, metadata (free-form string)       grants (below)
//
// Grants default closed for anything beyond listening: a token with a
// `stream` grant may listen unless `listen: false`; it may publish only with
// `publish: true`. `admin: true` lets a server call the project's API (the
// project is the one the signing key belongs to). `cloud` scopes a token to
// one cloud: read its status, and with `manage: true` deploy, scale, upgrade
// and tear it down.

import { LIMITS, IDENTITY_RE } from './constants';
import { isApiKeyId } from './ids';
import { JwtError, decodeJwt, isObject, nowSeconds, signJwt, verifyJwt, type VerifyJwtOptions } from './jwt';

export * from './jwt';

export interface StreamGrant {
  /** Stream name within the project (not the id), e.g. "main". */
  name: string;
  /** Default true when the stream grant is present. */
  listen?: boolean;
  /** Default false. */
  publish?: boolean;
}

export interface CloudGrant {
  /** Cloud id (`cld_...`). */
  id: string;
  /** Deploy, scale, upgrade, teardown, capacity and autoscale changes. Default false. */
  manage?: boolean;
}

export interface Grants {
  stream?: StreamGrant;
  admin?: boolean;
  cloud?: CloudGrant;
}

export interface AccessTokenClaims {
  /** API key id that signed the token. */
  iss: string;
  /** Identity. */
  sub: string;
  nbf: number;
  exp: number;
  iat?: number;
  /** Token id, for revocation lists. */
  jti?: string;
  name?: string;
  metadata?: string;
  grants: Grants;
}

export const MAX_METADATA_LENGTH = 4096;
export const MAX_NAME_LENGTH = 128;

export interface CreateAccessTokenOptions {
  keyId: string;
  secret: string;
  identity: string;
  grants: Grants;
  /** Lifetime in seconds; default LIMITS.tokenDefaultTtlS, at most LIMITS.tokenMaxTtlS. */
  ttlS?: number;
  name?: string;
  metadata?: string;
  jti?: string;
  /** Current time in seconds (tests). */
  nowS?: number;
}

/** Builds and validates the claims, then signs them. */
export async function createAccessToken(opts: CreateAccessTokenOptions): Promise<string> {
  const now = opts.nowS ?? nowSeconds();
  const ttl = opts.ttlS ?? LIMITS.tokenDefaultTtlS;
  if (!Number.isInteger(ttl) || ttl <= 0 || ttl > LIMITS.tokenMaxTtlS) {
    throw new RangeError(`ttlS must be an integer in 1..${LIMITS.tokenMaxTtlS}`);
  }
  const claims: AccessTokenClaims = {
    iss: opts.keyId,
    sub: opts.identity,
    iat: now,
    nbf: now,
    exp: now + ttl,
    grants: opts.grants,
    ...(opts.name !== undefined ? { name: opts.name } : {}),
    ...(opts.metadata !== undefined ? { metadata: opts.metadata } : {}),
    ...(opts.jti !== undefined ? { jti: opts.jti } : {}),
  };
  const problems = accessTokenClaimProblems(claims);
  if (problems.length > 0) throw new JwtError('invalid_claims', problems.join('; '));
  return signJwt(claims as unknown as Record<string, unknown>, opts.secret, { kid: opts.keyId });
}

/** Returns the secret for a key id, or null when the key is unknown or revoked. */
export type SecretLookup = (keyId: string) => string | null | undefined | Promise<string | null | undefined>;

/**
 * Verifies an access token: signature (with the secret of the key named in
 * `iss`), validity window, and claim shapes. Throws JwtError.
 */
export async function verifyAccessToken(
  token: string,
  secret: string | SecretLookup,
  opts: VerifyJwtOptions = {},
): Promise<AccessTokenClaims> {
  const { payload } = decodeJwt(token);
  const iss = payload['iss'];
  if (!isApiKeyId(iss)) throw new JwtError('invalid_claims', 'iss must be an API key id');
  const key = typeof secret === 'string' ? secret : await secret(iss);
  if (!key) throw new JwtError('unknown_key', `unknown or revoked key ${iss}`);
  const verified = await verifyJwt(token, key, { requireExp: true, ...opts });
  const problems = accessTokenClaimProblems(verified.payload);
  if (problems.length > 0) throw new JwtError('invalid_claims', problems.join('; '));
  return verified.payload as unknown as AccessTokenClaims;
}

/** Shape checks for access token claims; empty when valid. */
export function accessTokenClaimProblems(c: unknown): string[] {
  const out: string[] = [];
  if (!isObject(c)) return ['claims must be an object'];
  if (!isApiKeyId(c['iss'])) out.push('iss must be an API key id (WK...)');
  if (typeof c['sub'] !== 'string' || !IDENTITY_RE.test(c['sub'])) out.push('sub must be an identity of 1..128 printable chars');
  for (const k of ['nbf', 'exp'] as const) {
    if (typeof c[k] !== 'number' || !Number.isInteger(c[k])) out.push(`${k} must be an integer (seconds)`);
  }
  if (typeof c['nbf'] === 'number' && typeof c['exp'] === 'number') {
    if (c['exp'] <= c['nbf']) out.push('exp must be after nbf');
    if (c['exp'] - c['nbf'] > LIMITS.tokenMaxTtlS) out.push(`lifetime must be at most ${LIMITS.tokenMaxTtlS} s`);
  }
  if (c['name'] !== undefined && (typeof c['name'] !== 'string' || c['name'].length > MAX_NAME_LENGTH)) {
    out.push(`name must be a string of at most ${MAX_NAME_LENGTH} chars`);
  }
  if (c['metadata'] !== undefined && (typeof c['metadata'] !== 'string' || c['metadata'].length > MAX_METADATA_LENGTH)) {
    out.push(`metadata must be a string of at most ${MAX_METADATA_LENGTH} chars`);
  }
  const g = c['grants'];
  if (!isObject(g)) {
    out.push('grants must be an object');
    return out;
  }
  const s = g['stream'];
  if (s !== undefined) {
    if (!isObject(s) || typeof s['name'] !== 'string' || s['name'].length === 0) out.push('grants.stream.name is required');
    else {
      if (s['listen'] !== undefined && typeof s['listen'] !== 'boolean') out.push('grants.stream.listen must be boolean');
      if (s['publish'] !== undefined && typeof s['publish'] !== 'boolean') out.push('grants.stream.publish must be boolean');
    }
  }
  if (g['admin'] !== undefined && typeof g['admin'] !== 'boolean') out.push('grants.admin must be boolean');
  const cl = g['cloud'];
  if (cl !== undefined) {
    if (!isObject(cl) || typeof cl['id'] !== 'string' || !cl['id'].startsWith('cld_')) out.push('grants.cloud.id must be a cloud id');
    else if (cl['manage'] !== undefined && typeof cl['manage'] !== 'boolean') out.push('grants.cloud.manage must be boolean');
  }
  if (s === undefined && g['admin'] !== true && cl === undefined) out.push('grants must name a stream, admin or a cloud');
  return out;
}

/** May this token listen to `stream` (by name)? */
export function canListen(claims: AccessTokenClaims, stream: string): boolean {
  const s = claims.grants.stream;
  return s !== undefined && s.name === stream && s.listen !== false;
}

/** May this token publish to `stream` (by name)? */
export function canPublish(claims: AccessTokenClaims, stream: string): boolean {
  const s = claims.grants.stream;
  return s !== undefined && s.name === stream && s.publish === true;
}

export function isAdmin(claims: AccessTokenClaims): boolean {
  return claims.grants.admin === true;
}

/** Read access to a cloud: admin tokens, or a cloud grant naming it. */
export function canViewCloud(claims: AccessTokenClaims, cloudId: string): boolean {
  return isAdmin(claims) || claims.grants.cloud?.id === cloudId;
}

/** Change access to a cloud: admin tokens, or a cloud grant naming it with manage. */
export function canManageCloud(claims: AccessTokenClaims, cloudId: string): boolean {
  if (isAdmin(claims)) return true;
  const c = claims.grants.cloud;
  return c !== undefined && c.id === cloudId && c.manage === true;
}
