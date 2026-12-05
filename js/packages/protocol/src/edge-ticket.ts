// Fixed 56-byte binary capability ticket (`NTL1`) verified with domain-separated
// 128-bit truncated HMAC-SHA256, plus 1-second auth control snapshot and
// authoritative edge usage wire types.
//
// Wire layout (big-endian, 56 bytes total -> 75-char unpadded base64url),
// matching wavey-ai/needletail crates/edge-auth/src/ticket.rs bit-for-bit:
//   0..2   : magic "NT" (0x4E, 0x54)
//   2      : version (1)
//   3      : perms bitmask (PERM_LISTEN | PERM_PUBLISH | PERM_ADMIN)
//   4..6   : kid (u16be)
//   6..8   : flags (u16be, FLAG_WILDCARD_STREAM = 0x0001)
//   8..16  : tenant_id (u64be = first 8 bytes BE of SHA-256("needletail-tenant-id-v1\0" || id))
//   16..24 : stream_id (u64be)
//   24..32 : session_id (u64be)
//   32..36 : exp_sec (u32be, Unix timestamp seconds)
//   36..40 : grant_epoch (u32be)
//   40..56 : first 16 bytes of HMAC-SHA256(key[kid], "needletail-edge-ticket-v1\0" || body[0..40])

import { base64UrlDecode, base64UrlEncode, timingSafeEqual, utf8Encode } from './encoding';

export const TICKET_MAGIC_0 = 0x4e; // 'N'
export const TICKET_MAGIC_1 = 0x54; // 'T'
export const TICKET_VERSION = 1;
export const TICKET_BODY_BYTES = 40;
export const TICKET_MAC_BYTES = 16;
export const TICKET_BYTES = TICKET_BODY_BYTES + TICKET_MAC_BYTES;
export const TICKET_B64_LEN = 75;

export const TICKET_MAC_DOMAIN = 'needletail-edge-ticket-v1\0';
export const TENANT_ID_DOMAIN = 'needletail-tenant-id-v1\0';

export const PERM_LISTEN = 0x01;
export const PERM_PUBLISH = 0x02;
export const PERM_ADMIN = 0x04;

export const FLAG_WILDCARD_STREAM = 0x0001;

export interface EdgeTicketClaims {
  version: number;
  perms: number;
  kid: number;
  flags: number;
  tenantId: bigint;
  streamId: bigint;
  sessionId: bigint;
  expSec: number;
  grantEpoch: number;
}

export interface ParsedEdgeTicket {
  claims: EdgeTicketClaims;
  body: Uint8Array<ArrayBuffer>;
  mac: Uint8Array<ArrayBuffer>;
}

export class EdgeTicketError extends Error {
  constructor(
    readonly code:
      | 'malformed_encoding'
      | 'invalid_magic'
      | 'unsupported_version'
      | 'invalid_key'
      | 'invalid_claims'
      | 'invalid_mac',
    message: string,
  ) {
    super(message);
    this.name = 'EdgeTicketError';
  }
}

export interface TenantCaps {
  max_egress_bps?: number | null;
  max_concurrent_listeners?: number | null;
  suspended: boolean;
}

/**
 * JSON-safe wire representation of the 1-second auth control snapshot
 * (`AuthControlSnapshotWire` in `needletail/crates/edge-auth/src/snapshot.rs`).
 * All u64 map keys and session IDs are decimal strings so JS/Workers never lose
 * precision above 2^53.
 */
export interface AuthControlSnapshotWire {
  version: number;
  generated_at_sec: number;
  keys: Record<string, string>;
  tenant_min_epoch: Record<string, number>;
  stream_min_epoch: Record<string, number>;
  revoked_sessions: string[];
  tenant_caps: Record<string, TenantCaps>;
}

/**
 * Authoritative per-tenant / per-stream usage delta emitted by an edge node
 * (`TenantUsageDelta` in `needletail/crates/edge-auth/src/meter.rs`).
 */
export interface TenantUsageDelta {
  /** Decimal string u64 for JS/JSON precision safety. */
  tenant_id: string;
  stream_id: string;
  bytes_out: number;
  requests: number;
  active_sessions: number;
  listener_ms: number;
}

export interface EdgeUsageReportRequest {
  node_id: string;
  reported_at_sec?: number;
  deltas: TenantUsageDelta[];
}

export interface EdgeUsageReportResponse {
  accepted: number;
  suspended_tenants: string[];
}

export interface EdgeAuthRevokeRequest {
  org_id?: string;
  project_id?: string;
  stream_id?: string;
  session_id?: string;
  /** Seconds until a revoked session entry expires from the snapshot (default 3600). */
  ttl_s?: number;
  /** Optionally suspend/unsuspend the named org or project. */
  suspended?: boolean;
  /** Optionally rotate the cloud's active edge HMAC signing key (new kid). */
  rotate_key?: boolean;
}

export interface EdgeAuthRevokeResponse {
  ok: true;
  cloud_id: string;
  tenant_epoch?: number;
  stream_epoch?: number;
  revoked_session_id?: string;
  rotated_kid?: number;
}

const TICKET_MAC_DOMAIN_BYTES = utf8Encode(TICKET_MAC_DOMAIN);
const TENANT_ID_DOMAIN_BYTES = utf8Encode(TENANT_ID_DOMAIN);

function toArrayBufferView(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    return bytes as Uint8Array<ArrayBuffer>;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function assertUintRange(name: string, value: number, max: number): void {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new EdgeTicketError('invalid_claims', `${name} must be an integer in 0..${max}`);
  }
}

function assertU64(name: string, value: bigint): void {
  if (value < 0n || value > 0xffff_ffff_ffff_ffffn) {
    throw new EdgeTicketError('invalid_claims', `${name} must be an unsigned 64-bit integer`);
  }
}

/**
 * Deterministically derives a 64-bit numeric `tenant_id` from a project or org ID:
 * first 8 bytes big-endian of SHA-256("needletail-tenant-id-v1\0" || id).
 */
export async function tenantIdFromString(id: string): Promise<bigint> {
  const idBytes = utf8Encode(id);
  const input = new Uint8Array(TENANT_ID_DOMAIN_BYTES.length + idBytes.length);
  input.set(TENANT_ID_DOMAIN_BYTES, 0);
  input.set(idBytes, TENANT_ID_DOMAIN_BYTES.length);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
  const dv = new DataView(digest.buffer, digest.byteOffset, digest.byteLength);
  return dv.getBigUint64(0, false);
}

/** Encodes the 40-byte big-endian ticket body (without MAC). */
export function encodeEdgeTicketBody(claims: EdgeTicketClaims): Uint8Array<ArrayBuffer> {
  assertUintRange('version', claims.version, 0xff);
  assertUintRange('perms', claims.perms, 0xff);
  assertUintRange('kid', claims.kid, 0xffff);
  assertUintRange('flags', claims.flags, 0xffff);
  assertU64('tenantId', claims.tenantId);
  assertU64('streamId', claims.streamId);
  assertU64('sessionId', claims.sessionId);
  assertUintRange('expSec', claims.expSec, 0xffff_ffff);
  assertUintRange('grantEpoch', claims.grantEpoch, 0xffff_ffff);

  const body = new Uint8Array(TICKET_BODY_BYTES);
  const dv = new DataView(body.buffer);
  body[0] = TICKET_MAGIC_0;
  body[1] = TICKET_MAGIC_1;
  body[2] = claims.version;
  body[3] = claims.perms;
  dv.setUint16(4, claims.kid, false);
  dv.setUint16(6, claims.flags, false);
  dv.setBigUint64(8, claims.tenantId, false);
  dv.setBigUint64(16, claims.streamId, false);
  dv.setBigUint64(24, claims.sessionId, false);
  dv.setUint32(32, claims.expSec, false);
  dv.setUint32(36, claims.grantEpoch, false);
  return body;
}

async function computeEdgeTicketMac(body: Uint8Array, key: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  if (key.byteLength !== 32) {
    throw new EdgeTicketError('invalid_key', `edge ticket HMAC key must be 32 bytes (got ${key.byteLength})`);
  }
  const keyBuf = toArrayBufferView(key);
  const hmacKey = await crypto.subtle.importKey('raw', keyBuf, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const msg = new Uint8Array(TICKET_MAC_DOMAIN_BYTES.length + TICKET_BODY_BYTES);
  msg.set(TICKET_MAC_DOMAIN_BYTES, 0);
  msg.set(body.subarray(0, TICKET_BODY_BYTES), TICKET_MAC_DOMAIN_BYTES.length);
  const full = new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, msg));
  const truncated = new Uint8Array(TICKET_MAC_BYTES);
  truncated.set(full.subarray(0, TICKET_MAC_BYTES));
  return truncated;
}

/** Signs claims with a 32-byte key into the 56-byte binary NTL1 ticket. */
export async function signEdgeTicket(claims: EdgeTicketClaims, key: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const body = encodeEdgeTicketBody(claims);
  const mac = await computeEdgeTicketMac(body, key);
  const out = new Uint8Array(TICKET_BYTES);
  out.set(body, 0);
  out.set(mac, TICKET_BODY_BYTES);
  return out;
}

/** Signs claims and returns the 75-character unpadded base64url ticket string. */
export async function signEdgeTicketB64(claims: EdgeTicketClaims, key: Uint8Array): Promise<string> {
  return base64UrlEncode(await signEdgeTicket(claims, key));
}

/**
 * Parses a 56-byte binary ticket or 75-char unpadded base64url ticket without
 * verifying its MAC. Validates length, magic bytes, and version.
 */
export function parseEdgeTicketUnverified(input: string | Uint8Array): ParsedEdgeTicket {
  let raw: Uint8Array<ArrayBuffer>;
  if (typeof input === 'string') {
    if (input.length !== TICKET_B64_LEN || input.includes('=') || input.includes('+') || input.includes('/')) {
      throw new EdgeTicketError('malformed_encoding', 'edge ticket must be a 75-char unpadded base64url string');
    }
    try {
      raw = base64UrlDecode(input);
    } catch {
      throw new EdgeTicketError('malformed_encoding', 'edge ticket is not valid base64url');
    }
  } else {
    raw = toArrayBufferView(input);
  }
  if (raw.byteLength !== TICKET_BYTES) {
    throw new EdgeTicketError('malformed_encoding', `edge ticket must be ${TICKET_BYTES} bytes`);
  }
  if (raw[0] !== TICKET_MAGIC_0 || raw[1] !== TICKET_MAGIC_1) {
    throw new EdgeTicketError('invalid_magic', 'invalid edge ticket magic');
  }
  const version = raw[2] as number;
  if (version !== TICKET_VERSION) {
    throw new EdgeTicketError('unsupported_version', `unsupported edge ticket version ${version}`);
  }
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const claims: EdgeTicketClaims = {
    version,
    perms: raw[3] as number,
    kid: dv.getUint16(4, false),
    flags: dv.getUint16(6, false),
    tenantId: dv.getBigUint64(8, false),
    streamId: dv.getBigUint64(16, false),
    sessionId: dv.getBigUint64(24, false),
    expSec: dv.getUint32(32, false),
    grantEpoch: dv.getUint32(36, false),
  };
  const body = new Uint8Array(TICKET_BODY_BYTES);
  body.set(raw.subarray(0, TICKET_BODY_BYTES));
  const mac = new Uint8Array(TICKET_MAC_BYTES);
  mac.set(raw.subarray(TICKET_BODY_BYTES, TICKET_BYTES));
  return { claims, body, mac };
}

/** Decodes and verifies a 75-char unpadded base64url NTL1 ticket in constant time. */
export async function verifyEdgeTicketB64(encoded: string, key: Uint8Array): Promise<EdgeTicketClaims> {
  const { claims, body, mac } = parseEdgeTicketUnverified(encoded);
  const expected = await computeEdgeTicketMac(body, key);
  if (!timingSafeEqual(expected, mac)) {
    throw new EdgeTicketError('invalid_mac', 'invalid edge ticket MAC');
  }
  return claims;
}
