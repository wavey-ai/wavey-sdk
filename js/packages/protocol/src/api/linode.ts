// Linode connections: the second way to give Wavey a Linode account. The
// first is the customer's own wavey-agent (the token stays on their host).
// Here a Wavey-run "managed" agent (kind 'hosted') holds an X25519 key; the
// customer's browser or CLI seals a Linode token to it (sealed-token.ts) and
// api.wavey.io stores and forwards only that ciphertext. The agent opens it
// in memory for each job of the connection's clouds.

import type { IsoTime } from './common';

/** One scope of the Linode personal access token a managed connection needs. */
export interface LinodeTokenScope {
  /** The scope's name in Linode Cloud Manager's "Create Personal Access Token" form. */
  label: string;
  access: 'Read/Write' | 'Read Only';
  why: string;
}

/** Exactly what to grant; every other scope stays "No Access". */
export const LINODE_TOKEN_SCOPES: readonly LinodeTokenScope[] = [
  { label: 'Linodes', access: 'Read/Write', why: 'create, boot, resize and delete the mesh nodes (only those tagged with a cloud run id)' },
  { label: 'Firewalls', access: 'Read/Write', why: "each lab's Cloud Firewall and the listener and publisher rules on it" },
  { label: 'VPCs (covers VLANs)', access: 'Read/Write', why: 'the private network between the nodes in a region' },
  { label: 'Events', access: 'Read Only', why: 'follow creates and deletes until they finish' },
];

/** The token expiry Wavey recommends (Linode offers 1, 3, 6, 12 months or never). */
export const LINODE_TOKEN_EXPIRY_HINT = '1 month; connect again with a new token when it runs out (not "Never")';

export const LINODE_CONNECTION_LIMITS = {
  /** Default and maximum of the connection's spend cap (USD, all its clouds' Linode cost, kept to their watchdogs). */
  defaultSpendCapUsd: 50,
  maxSpendCapUsd: 1000,
  /** Default and maximum hourly cap per cloud of the connection (USD/h, list price). */
  defaultMaxHourlyUsd: 1,
  maxHourlyUsd: 10,
  /** A verify claimed by an agent and not answered within this many seconds is handed out again. */
  verifyLeaseS: 120,
  /**
   * Abuse limits: every new connection makes the managed agent call Linode
   * with the token, so creating them must not become a free oracle for
   * whether a token works and whose account it is.
   */
  maxActivePerOrg: 20,
  createsPerOrgPerHour: 10,
} as const;

export type LinodeConnectionStatus = 'pending' | 'verified' | 'failed' | 'revoked';

/** A connection as the dashboard and CLI see it. The sealed token is never returned. */
export interface LinodeConnection {
  id: string;
  org_id: string;
  label: string;
  /** The managed agent the token is sealed to. */
  agent_id: string;
  agent_name: string | null;
  /** Key id of the agent key the token is sealed to (sealKeyId). */
  key_id: string;
  /** pending: waiting for the agent's read-only check; verified; failed (see verify_error); revoked. */
  status: LinodeConnectionStatus;
  /** The Linode username the token belongs to (from GET /v4/profile). */
  account_label: string | null;
  verify_error: string | null;
  verified_at: IsoTime | null;
  spend_cap_usd: number;
  max_hourly_usd: number;
  /** Clouds created on this connection. */
  cloud_ids: string[];
  created_by: string;
  created_at: IsoTime;
  /** Last time the API handed the sealed token to the agent with a job. */
  last_used_at: IsoTime | null;
  revoked_at: IsoTime | null;
  /**
   * Whether a cloud can be created on (or moved onto) this connection now
   * (wave 10), on the list (GET /v1/linode/connections) and every read of
   * one connection: exactly what cloudCreate and the move then do, as
   * LinodeConnectionAgent.usable. Absent from older APIs.
   */
  usable?: boolean;
  /** Why not (LinodeConnectionUnusableReason, wave 9's reasons, first that applies); null while usable. Absent from older APIs. */
  unusable_reason?: LinodeConnectionUnusableReason | null;
}

/** A Wavey-run agent a customer can seal a Linode token to. */
export interface ManagedAgent {
  id: string;
  name: string;
  /** X25519 public key, raw 32 bytes, base64url. */
  public_key: string;
  key_id: string;
  online: boolean;
  last_seen_at: IsoTime | null;
  /**
   * The agent's own watchdog limit in hours (wave 7): its last reported
   * AgentCapabilities.max_watchdog_hours, as Agent.max_watchdog_hours and
   * Cloud.agent_max_watchdog_hours. A cloud created on a connection sealed
   * to this agent is run by it, so a deploy's watchdog_hours above this is
   * refused (beyondAgentDeployLimit), and so is an extension more than this
   * from now: the wizard can warn before the cloud exists. Null when the
   * agent does not report one. Absent from older APIs.
   */
  max_watchdog_hours?: number | null;
}

// GET /v1/linode/managed-agents -> List<ManagedAgent>   (user: a session or a
// personal token, not an API key: managed agents and Linode connections
// belong to orgs and users, not to one project. A project's API key reads
// the same limit on its clouds, Cloud.agent_max_watchdog_hours, checks a
// deploy with POST .../clouds/{c}/deploy/check, and since wave 8 reads one
// connection's agent and limit before any cloud exists with
// GET /v1/projects/{p}/linode/connections/{c}/agent, LinodeConnectionAgent.)

/**
 * `details` of the 409 `conflict` refusing work because a Linode connection
 * was revoked (wave 8): a deploy, deploy check, scale, upgrade, teardown or
 * load test of a cloud on that connection (the message "the cloud's Linode
 * connection was revoked: …"), and POST /v1/linode/connections/{c}/verify of
 * a revoked connection. The code and message are unchanged; tell this case
 * from another conflict by `details.reason`. APIs before wave 8 send no
 * details here (match the message there).
 */
export interface LinodeConnectionRevokedDetails {
  reason: 'linode_connection_revoked';
  /** The revoked connection (lnc_…). */
  linode_connection_id: string;
}

/** Whether an error's `details` is LinodeConnectionRevokedDetails. */
export function isLinodeConnectionRevokedDetails(details: unknown): details is LinodeConnectionRevokedDetails {
  if (typeof details !== 'object' || details === null || Array.isArray(details)) return false;
  const d = details as Record<string, unknown>;
  return d['reason'] === 'linode_connection_revoked' && typeof d['linode_connection_id'] === 'string';
}

// GET /v1/projects/{project}/linode/connections/{connection}/agent -> LinodeConnectionAgent   (wave 8)
// The managed agent a connection of the project's org is sealed to, and its
// limit, for a project's API key (an admin token with admin: true) as well as
// a user of the org: the CLI wizard can warn before it creates a draft on the
// connection. Exactly what such a key could already learn by creating a draft
// on the connection (cloudCreate takes linode_connection_id from an API key)
// and reading the cloud, without the draft. The connection must be of the
// project's org, else 404 (the same whether it exists or not); a token
// limited to one cloud is refused (403), as for cloudCreate. There is no list
// for API keys: connections (labels, Linode accounts) stay user-only
// (GET /v1/linode/connections), so the caller passes the id it was given.
/**
 * Why a cloud cannot be created on (or moved onto) a Linode connection now
 * (wave 9), first that applies:
 * - 'connection_revoked': the connection was revoked (connect again);
 * - 'agent_revoked': the managed agent its token is sealed to was revoked
 *   (connect again, to an agent that is enrolled);
 * - 'not_enrolled': that agent no longer exists, or is not a Wavey-managed
 *   agent (connect again);
 * - 'verify_failed': the agent's read-only check of the token failed (see
 *   the connection's verify_error; fix the token's scopes and verify again);
 * - 'not_verified': the agent has not checked the token yet (wait, or
 *   verify again).
 */
export type LinodeConnectionUnusableReason = 'connection_revoked' | 'agent_revoked' | 'not_enrolled' | 'verify_failed' | 'not_verified';

/**
 * `details` of the refusal to create a cloud on (or move one onto) a Linode
 * connection that is not usable now (wave 9): 400 `invalid_body` for the
 * connection itself ('not_found': not a connection of the project's org;
 * 'connection_revoked', 'verify_failed', 'not_verified'), 503 `unavailable`
 * for its managed agent ('agent_revoked', 'not_enrolled'). The messages are
 * unchanged. `problems` is the list invalid_body sent before wave 9 (one
 * problem, the message): read it with errorProblems(error) either way.
 */
export interface LinodeConnectionUnusableDetails {
  reason: LinodeConnectionUnusableReason | 'not_found';
  linode_connection_id: string;
  problems: string[];
}

/** Whether an error's `details` is LinodeConnectionUnusableDetails (wave 9). */
export function isLinodeConnectionUnusableDetails(details: unknown): details is LinodeConnectionUnusableDetails {
  if (typeof details !== 'object' || details === null || Array.isArray(details)) return false;
  const d = details as Record<string, unknown>;
  const reasons = ['not_found', 'connection_revoked', 'agent_revoked', 'not_enrolled', 'verify_failed', 'not_verified'];
  return typeof d['reason'] === 'string' && reasons.includes(d['reason']) && typeof d['linode_connection_id'] === 'string' && Array.isArray(d['problems']);
}

export interface LinodeConnectionAgent {
  connection_id: string;
  status: LinodeConnectionStatus;
  /** Whether a cloud can be created on it now (verified, not revoked, its agent enrolled): what cloudCreate accepts. */
  usable: boolean;
  /** Why not (wave 9): null while usable. Always sent since wave 9; absent from older APIs. */
  unusable_reason?: LinodeConnectionUnusableReason | null;
  /** The managed agent the token is sealed to, which runs the connection's clouds. */
  agent_id: string;
  agent_name: string | null;
  agent_online: boolean;
  /** Whether that agent is revoked (as Cloud.agent_revoked); its limit is then null. */
  agent_revoked: boolean;
  /**
   * The agent's own watchdog limit in hours (as ManagedAgent.max_watchdog_hours
   * and, once a cloud exists, Cloud.agent_max_watchdog_hours): a deploy's
   * watchdog_hours above it is refused (beyondAgentDeployLimit). Null when
   * the agent reports none, or is revoked.
   */
  max_watchdog_hours: number | null;
}

// POST /v1/linode/connections   (user; org owner or admin)
export interface LinodeConnectionCreateRequest {
  /** Default the caller's only org. */
  org_id?: string;
  label: string;
  agent_id: string;
  /** The key id the browser sealed to (must be the agent's current key). */
  key_id: string;
  /** `wls1....`: sealLinodeToken({publicKey, orgId, token}). Never the token itself. */
  sealed: string;
  spend_cap_usd?: number;
  max_hourly_usd?: number;
}

// GET /v1/linode/connections?org_id= -> List<LinodeConnection>
// GET /v1/linode/connections/{connection} -> LinodeConnection
// POST /v1/linode/connections/{connection}/verify -> LinodeConnection (status pending again)
// DELETE /v1/linode/connections/{connection}?force=1 -> LinodeConnectionDeleteResponse

export interface LinodeConnectionDeleteQuery {
  /** Revoke even while clouds of the connection are deployed (they keep running until their watchdog). */
  force?: boolean;
}

export interface LinodeConnectionDeleteResponse {
  id: string;
  deleted: true;
  /** Deployed clouds still in the Linode account (only with force). */
  clouds_left: string[];
}

/** What the API hands a managed agent with a job of a connection's cloud (and on heartbeats). */
export interface LinodeGrant {
  connection_id: string;
  /** The connection's org: the agent opens the sealed token for it (AAD). */
  org_id: string;
  key_id: string;
  sealed: string;
  spend_cap_usd: number;
  max_hourly_usd: number;
}

/** A read-only check of a newly connected token, handed to its agent with the job poll. */
export interface AgentLinodeVerifyTask {
  connection_id: string;
  org_id: string;
  key_id: string;
  sealed: string;
}

export interface LinodeVerifyCheck {
  /** e.g. "GET /v4/profile". */
  call: string;
  ok: boolean;
  status: number;
}

// POST /v1/agent/linode/connections/{connection}/verify   (agent)
export interface AgentLinodeVerifyRequest {
  ok: boolean;
  /** Linode username of the token (GET /v4/profile). */
  account_label?: string;
  error?: string;
  checks: LinodeVerifyCheck[];
}
