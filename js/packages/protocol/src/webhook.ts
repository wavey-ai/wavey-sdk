// Webhooks: event names, payload shape, signing and verification.
//
// Each delivery is `POST <url>` with `Content-Type: application/webhook+json`
// and `Authorization: <JWT>` (no "Bearer"; a "Bearer " prefix is tolerated on
// receipt). The JWT is HS256, signed with the API secret the endpoint names
// (`iss` = its key id), and carries `sha256` = base64 SHA-256 of the exact
// body bytes. Receivers must verify against the raw body, not re-serialised
// JSON.

import { HEADERS, LIMITS } from './constants';
import { sha256Base64, timingSafeEqual, utf8Encode } from './encoding';
import { isApiKeyId } from './ids';
import { JwtError, bearerToken, decodeJwt, isObject, nowSeconds, signJwt, verifyJwt } from './jwt';
import type { SecretLookup } from './token';
import type { AlertSeverity, Lane, NodeRole, NodeState } from './telemetry';

export const WEBHOOK_EVENTS = [
  'stream_started',
  'stream_ended',
  'listener_joined',
  'listener_left',
  'cloud_deployed',
  'cloud_down',
  'scale_up',
  'scale_down',
  'upgrade_started',
  'upgrade_finished',
  'node_unhealthy',
  'alert',
] as const;

export type WebhookEventName = (typeof WEBHOOK_EVENTS)[number];

export function isWebhookEventName(value: unknown): value is WebhookEventName {
  return typeof value === 'string' && (WEBHOOK_EVENTS as readonly string[]).includes(value);
}

/**
 * listener_joined / listener_left are sampled for large audiences: the API
 * sends every one below this many concurrent listeners on the stream, and a
 * 1-in-N sample above it (with `listener.sample_rate` set).
 */
export const LISTENER_EVENT_FULL_BELOW = 1000;

export interface WebhookStreamInfo {
  id: string;
  name: string;
  mesh_stream_id: string | null;
  status: 'idle' | 'live' | 'ended';
  listeners?: number;
}

export interface WebhookCloudInfo {
  id: string;
  name: string;
  kind: 'hosted' | 'byo';
  status: string;
  hourly_usd?: number;
}

export interface WebhookListenerInfo {
  session_id: string;
  identity?: string;
  region: string;
  edge: string;
  lane: Lane;
  /** Seconds listened (listener_left only). */
  duration_s?: number;
  /** Present when sampled: 1 event stands for this many. */
  sample_rate?: number;
}

export interface WebhookScaleInfo {
  region: string;
  from_edges: number;
  to_edges: number;
  reason: 'manual' | 'autoscale' | 'capacity';
  job_id: string;
}

export interface WebhookUpgradeInfo {
  job_id: string;
  kit: string;
  tier: string;
  ok?: boolean;
}

export interface WebhookNodeInfo {
  name: string;
  role: NodeRole;
  region: string;
  state: NodeState;
}

export interface WebhookAlertInfo {
  severity: AlertSeverity;
  code: string;
  message: string;
  node?: string;
}

export interface WebhookEvent {
  /** Event id (`evt_...`); the same id on every retry of a delivery. */
  id: string;
  event: WebhookEventName;
  /** ISO 8601 UTC. */
  created_at: string;
  project_id: string;
  stream?: WebhookStreamInfo;
  cloud?: WebhookCloudInfo;
  listener?: WebhookListenerInfo;
  scale?: WebhookScaleInfo;
  upgrade?: WebhookUpgradeInfo;
  node?: WebhookNodeInfo;
  alert?: WebhookAlertInfo;
}

/** Claims inside the webhook Authorization JWT. */
export interface WebhookClaims {
  iss: string;
  /** base64 (standard, padded) SHA-256 of the body. */
  sha256: string;
  iat: number;
  nbf: number;
  exp: number;
}

export interface SignWebhookOptions {
  keyId: string;
  secret: string;
  /** Lifetime of the JWT; default LIMITS.webhookTokenTtlS. */
  ttlS?: number;
  nowS?: number;
}

export interface SignedWebhook {
  body: string;
  headers: Record<string, string>;
}

/** Signs a body; returns the Authorization header value (a bare JWT). */
export async function signWebhookBody(body: string, opts: SignWebhookOptions): Promise<string> {
  if (!isApiKeyId(opts.keyId)) throw new TypeError('keyId must be an API key id');
  const now = opts.nowS ?? nowSeconds();
  const claims: WebhookClaims = {
    iss: opts.keyId,
    sha256: await sha256Base64(body),
    iat: now,
    nbf: now,
    exp: now + (opts.ttlS ?? LIMITS.webhookTokenTtlS),
  };
  return signJwt(claims as unknown as Record<string, unknown>, opts.secret, { kid: opts.keyId });
}

/** Serialises an event and signs it; returns the body and headers to POST. */
export async function signWebhook(event: WebhookEvent, opts: SignWebhookOptions): Promise<SignedWebhook> {
  const body = JSON.stringify(event);
  const auth = await signWebhookBody(body, opts);
  return {
    body,
    headers: {
      'Content-Type': HEADERS.webhookContentType,
      Authorization: auth,
    },
  };
}

export interface VerifyWebhookOptions {
  nowS?: number;
  leewayS?: number;
}

/**
 * Verifies a delivery and returns the parsed event. `secret` is the API
 * secret, or a lookup from key id to secret. Throws JwtError
 * (`bad_signature`, `expired`, `invalid_claims` when the body hash differs,
 * `unknown_key`, `malformed`).
 */
export async function verifyWebhook(
  rawBody: string,
  authorization: string | null | undefined,
  secret: string | SecretLookup,
  opts: VerifyWebhookOptions = {},
): Promise<WebhookEvent> {
  if (!authorization) throw new JwtError('malformed', 'missing Authorization header');
  const token = bearerToken(authorization) ?? authorization.trim();
  const { payload } = decodeJwt(token);
  const iss = payload['iss'];
  if (!isApiKeyId(iss)) throw new JwtError('invalid_claims', 'iss must be an API key id');
  const key = typeof secret === 'string' ? secret : await secret(iss);
  if (!key) throw new JwtError('unknown_key', `unknown or revoked key ${iss}`);
  const verified = await verifyJwt<Record<string, unknown>>(token, key, { requireExp: true, ...opts });
  const claimed = verified.payload['sha256'];
  if (typeof claimed !== 'string') throw new JwtError('invalid_claims', 'missing sha256 claim');
  const actual = await sha256Base64(rawBody);
  if (!timingSafeEqual(utf8Encode(claimed), utf8Encode(actual))) {
    throw new JwtError('invalid_claims', 'body hash does not match sha256 claim');
  }
  let event: unknown;
  try {
    event = JSON.parse(rawBody);
  } catch {
    throw new JwtError('malformed', 'body is not JSON');
  }
  if (!isObject(event) || typeof event['id'] !== 'string' || !isWebhookEventName(event['event'])) {
    throw new JwtError('malformed', 'body is not a Wavey webhook event');
  }
  return event as unknown as WebhookEvent;
}

/** Retry schedule for deliveries (seconds after the first attempt fails). */
export const WEBHOOK_RETRY_DELAYS_S = [10, 60, 300, 1800, 7200, 21600] as const;
/** A delivery counts as delivered on any 2xx within this timeout. */
export const WEBHOOK_TIMEOUT_MS = 10_000;
