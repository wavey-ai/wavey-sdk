// Public DNS names and certificates of a cloud's edges (docs/cloud/EDGE-TLS.md).
//
// Every cloud run gets its own subdomain under ntc.wavey.io, so names never
// collide between clouds or runs:
//
//   <node>.<run id>.ntc.wavey.io             A, one per edge node (DNS only, never proxied:
//                                            media is UDP/QUIC and TLS ends on the edge)
//   _acme-challenge.<run id>.ntc.wavey.io    TXT, ACME DNS-01 (only while an order is open)
//
// and one Let's Encrypt certificate for `<run id>.ntc.wavey.io` and
// `*.<run id>.ntc.wavey.io`. The bare name is the mesh's own TLS name
// (NEEDLETAIL_TLS_SERVER_NAME: the nodes' telemetry links verify it); the
// wildcard covers every node.
//
// The agent asks api.wavey.io to create and delete these records
// (POST/DELETE /v1/agent/clouds/{cloud}/dns); the API holds the zone token and
// accepts only names under the cloud's own run id.

import { isRunId } from './ids';

/** The Cloudflare zone the records live in. */
export const CLOUD_DNS_ZONE = 'wavey.io';
/** Parent of every cloud's subdomain. Nothing outside it is ever written. */
export const CLOUD_DNS_PARENT = 'ntc.wavey.io';
/** TTL of every record, seconds (Cloudflare's minimum outside Enterprise). */
export const CLOUD_DNS_TTL_S = 60;
export const ACME_CHALLENGE_LABEL = '_acme-challenge';

export const CLOUD_DNS_LIMITS = {
  /** Records in one POST. */
  maxRecordsPerRequest: 64,
  /** A records of one run (the agent's node cap is 40). */
  maxARecordsPerRun: 64,
  /** TXT records of one run (one per open DNS-01 authorization: two per order). */
  maxTxtRecordsPerRun: 4,
} as const;

export const CLOUD_DNS_RECORD_TYPES = ['A', 'TXT'] as const;
export type CloudDnsRecordType = (typeof CLOUD_DNS_RECORD_TYPES)[number];

export interface CloudDnsRecordInput {
  type: CloudDnsRecordType;
  /** Fully qualified, lower case, no trailing dot. */
  name: string;
  /** A: a public IPv4 address. TXT: an ACME dns-01 value (43 base64url chars). */
  content: string;
}

export interface CloudDnsRecord extends CloudDnsRecordInput {
  /** The DNS provider's record id. */
  id: string;
  ttl: number;
  proxied: false;
}

// ---- POST/DELETE /v1/agent/clouds/{cloud}/dns (agent) ----

export interface AgentDnsUpsertRequest {
  /** A records are upserted by name; TXT records are added unless the same value exists. */
  records: CloudDnsRecordInput[];
  /** Delete the run's A records that this request does not name (the set of edges changed). */
  prune_a?: boolean;
}

export interface AgentDnsResponse {
  /** `<run id>.ntc.wavey.io`. */
  domain: string;
  /** Every record of the run after the change. */
  records: CloudDnsRecord[];
}

export interface AgentDnsDeleteRequest {
  /** Only records of this type (default both). */
  type?: CloudDnsRecordType;
  /** Only these names (default every name of the run). */
  names?: string[];
  /** Only records with this value (with `names`; e.g. one ACME TXT value). */
  content?: string;
}

export interface AgentDnsDeleteResponse extends AgentDnsResponse {
  deleted: number;
}

// ---- names ----

/** `<run id>.ntc.wavey.io`; throws on a value that is not a run id. */
export function cloudDnsDomain(runId: string): string {
  if (!isRunId(runId)) throw new Error(`${runId} is not a run id`);
  return `${runId}.${CLOUD_DNS_PARENT}`;
}

/** `<node>.<run id>.ntc.wavey.io`; throws when the node name is not one DNS label. */
export function nodeDnsName(node: string, runId: string): string {
  const label = node.toLowerCase();
  if (!isDnsLabel(label)) throw new Error(`${node} is not a DNS label`);
  return `${label}.${cloudDnsDomain(runId)}`;
}

/** `_acme-challenge.<run id>.ntc.wavey.io`. */
export function acmeChallengeName(runId: string): string {
  return `${ACME_CHALLENGE_LABEL}.${cloudDnsDomain(runId)}`;
}

/** The names on a run's certificate: the bare domain (the mesh's TLS name) and its wildcard. */
export function certificateNames(runId: string): [string, string] {
  const d = cloudDnsDomain(runId);
  return [d, `*.${d}`];
}

/** One LDH label: a-z, 0-9 and inner hyphens, 1..63 chars (lower case). */
export function isDnsLabel(s: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s);
}

/**
 * The run id a managed name belongs to: `<label>.<run id>.ntc.wavey.io` or
 * `_acme-challenge.<run id>.ntc.wavey.io`; null for any other name (the
 * zone apex, the parent, other zones, deeper names).
 */
export function runIdOfDnsName(name: string): string | null {
  const n = name.toLowerCase().replace(/\.$/, '');
  const suffix = `.${CLOUD_DNS_PARENT}`;
  if (!n.endsWith(suffix)) return null;
  const labels = n.slice(0, -suffix.length).split('.');
  if (labels.length !== 2) return null;
  const [first, run] = labels as [string, string];
  if (!isRunId(run)) return null;
  if (first !== ACME_CHALLENGE_LABEL && !isDnsLabel(first)) return null;
  return run;
}

/** Whether a name is one this system may ever write (any run). */
export function isManagedDnsName(name: string): boolean {
  return runIdOfDnsName(name) !== null;
}

/** A unicast public IPv4 address (no private, loopback, link-local, CGNAT, multicast or reserved ranges). */
export function isPublicIpv4(s: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return false;
  const o = m.slice(1).map(Number) as [number, number, number, number];
  if (o.some((x, i) => x > 255 || String(x) !== m[i + 1])) return false;
  const [a, b] = o;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  return true;
}

/** An ACME dns-01 TXT value: base64url(SHA-256(key authorization)), 43 chars. */
export function isAcmeTxtValue(s: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(s);
}

/** Problems with one record of run `runId` (empty when the API may write it). */
export function cloudDnsRecordProblems(rec: unknown, runId: string, at = 'record'): string[] {
  if (typeof rec !== 'object' || rec === null || Array.isArray(rec)) return [`${at} must be an object`];
  const r = rec as Record<string, unknown>;
  const out: string[] = [];
  const type = r['type'];
  const name = typeof r['name'] === 'string' ? r['name'].toLowerCase() : null;
  const content = typeof r['content'] === 'string' ? r['content'] : null;
  if (type !== 'A' && type !== 'TXT') out.push(`${at}.type must be A or TXT`);
  if (name === null) out.push(`${at}.name must be a string`);
  if (content === null) out.push(`${at}.content must be a string`);
  if (out.length > 0 || name === null || content === null) return out;
  const domain = cloudDnsDomain(runId);
  if (runIdOfDnsName(name) !== runId) {
    out.push(`${at}.name ${name} is not a name of this cloud (<node>.${domain} or ${ACME_CHALLENGE_LABEL}.${domain})`);
    return out;
  }
  const first = name.slice(0, name.indexOf('.'));
  if (type === 'A') {
    if (first === ACME_CHALLENGE_LABEL) out.push(`${at}: ${name} takes TXT records only`);
    if (!isPublicIpv4(content)) out.push(`${at}.content must be a public IPv4 address`);
  } else {
    if (first !== ACME_CHALLENGE_LABEL) out.push(`${at}: TXT records go on ${ACME_CHALLENGE_LABEL}.${domain} only`);
    if (!isAcmeTxtValue(content)) out.push(`${at}.content must be an ACME dns-01 value (43 base64url characters)`);
  }
  return out;
}
