// Identifier and secret formats. Every generator uses crypto.getRandomValues.
//
//   resource ids   <prefix>_<26 chars>   e.g. prj_01kbx3j8q2m4c7v9a0d5e6f7gh
//                  10 chars of time (ms, Crockford base32) + 16 random chars,
//                  lowercase, so ids sort by creation time (usable as cursors).
//   API key ids    WK + 12 chars         e.g. WK7Q2M4C7V9A0D (public, uppercase)
//   API secrets    43 chars base64url    32 random bytes; shown once
//   bearer secrets <prefix>_<43 chars>   personal CLI tokens, agent keys and
//                  enrolment tokens carry a prefix so secret scanners and
//                  people can tell them apart.

import { base64UrlEncode } from './encoding';

/** Crockford base32 (no I, L, O, U). 32 symbols, so `byte & 31` has no bias. */
export const CROCKFORD32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export const ID_PREFIXES = {
  org: 'org',
  user: 'usr',
  project: 'prj',
  cloud: 'cld',
  stream: 'str',
  job: 'job',
  agent: 'agt',
  event: 'evt',
  webhook: 'whk',
  delivery: 'dlv',
  session: 'ses',
  personal_token: 'pat',
  linode_connection: 'lnc',
} as const;

export type IdKind = keyof typeof ID_PREFIXES;
export type IdPrefix = (typeof ID_PREFIXES)[IdKind];

/** Prefixes of bearer secrets (the full secret, not an id). */
export const SECRET_PREFIXES = {
  /** Personal token for the CLI (`POST /v1/cli/tokens`). */
  personal_token: 'wvp',
  /** Agent key, issued at enrolment, sent as Bearer by `wavey-agent`. */
  agent_key: 'wva',
  /** One-time enrolment token (1 h), exchanged for an agent key. */
  enrolment_token: 'wve',
} as const;

export type SecretKind = keyof typeof SECRET_PREFIXES;

export const ID_BODY_LENGTH = 26;
export const API_KEY_ID_PREFIX = 'WK';
export const API_KEY_ID_LENGTH = 14;
export const SECRET_LENGTH = 43;

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

function randomBase32(n: number): string {
  let out = '';
  for (const b of randomBytes(n)) out += CROCKFORD32[b & 31];
  return out;
}

function timeBase32(ms: number): string {
  let t = Math.max(0, Math.floor(ms));
  let out = '';
  for (let i = 0; i < 10; i++) {
    out = CROCKFORD32[t % 32] + out;
    t = Math.floor(t / 32);
  }
  return out;
}

/** A new resource id, for example `newId('project')` gives `prj_...`. */
export function newId(kind: IdKind, nowMs: number = Date.now()): string {
  return `${ID_PREFIXES[kind]}_${(timeBase32(nowMs) + randomBase32(16)).toLowerCase()}`;
}

const ID_BODY_RE = /^[0-9abcdefghjkmnpqrstvwxyz]{26}$/;

/** True when `value` is an id of the given kind (prefix and body). */
export function isId(kind: IdKind, value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const prefix = `${ID_PREFIXES[kind]}_`;
  return value.startsWith(prefix) && ID_BODY_RE.test(value.slice(prefix.length));
}

/** Creation time in ms encoded in a resource id, or null if malformed. */
export function idTimeMs(id: string): number | null {
  const at = id.indexOf('_');
  const body = id.slice(at + 1, at + 11).toUpperCase();
  if (at < 0 || body.length !== 10) return null;
  let t = 0;
  for (const ch of body) {
    const v = CROCKFORD32.indexOf(ch);
    if (v < 0) return null;
    t = t * 32 + v;
  }
  return t;
}

/** A new API key id: `WK` + 12 uppercase Crockford base32 characters. */
export function newApiKeyId(): string {
  return API_KEY_ID_PREFIX + randomBase32(12);
}

const API_KEY_ID_RE = /^WK[0-9ABCDEFGHJKMNPQRSTVWXYZ]{12}$/;

export function isApiKeyId(value: unknown): value is string {
  return typeof value === 'string' && API_KEY_ID_RE.test(value);
}

/** A new API secret: 32 random bytes as 43 base64url characters. */
export function newApiSecret(): string {
  return base64UrlEncode(randomBytes(32));
}

const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;

export function isApiSecret(value: unknown): value is string {
  return typeof value === 'string' && SECRET_RE.test(value);
}

/** A new prefixed bearer secret, for example `wva_<43 chars>` for an agent key. */
export function newPrefixedSecret(kind: SecretKind): string {
  return `${SECRET_PREFIXES[kind]}_${newApiSecret()}`;
}

export function isPrefixedSecret(kind: SecretKind, value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const prefix = `${SECRET_PREFIXES[kind]}_`;
  return value.startsWith(prefix) && SECRET_RE.test(value.slice(prefix.length));
}

/** Invite codes: 4 groups of 4 Crockford characters, e.g. `7Q2M-4C7V-9A0D-5E6F`. */
export function newInviteCode(): string {
  const s = randomBase32(16);
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}`;
}

const INVITE_RE = /^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{4}(-[0-9ABCDEFGHJKMNPQRSTVWXYZ]{4}){3}$/;

/** Accepts lower case and missing dashes; returns the canonical code or null. */
export function normaliseInviteCode(value: string): string | null {
  const raw = value.trim().toUpperCase().replace(/[\s-]/g, '');
  if (raw.length !== 16) return null;
  const code = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
  return INVITE_RE.test(code) ? code : null;
}

/**
 * Run ids for a cloud's Linode resources (lab tag `needletail-small-mesh-<run id>`,
 * instance labels `ntsm-<run id>-<node>`): `wv` + 8 lowercase base32 chars.
 * Short because Linode labels are limited to 64 characters.
 */
export function newRunId(): string {
  return `wv${randomBase32(8).toLowerCase()}`;
}

export function isRunId(value: unknown): value is string {
  return typeof value === 'string' && /^wv[0-9abcdefghjkmnpqrstvwxyz]{8}$/.test(value);
}
