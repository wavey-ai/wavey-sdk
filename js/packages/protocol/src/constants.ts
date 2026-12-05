// Names every component must agree on: hosts, headers, cookies, env vars,
// limits. Brand: Wavey (wavey.io), powered by Needletail.

export const BRAND = {
  product: 'Wavey',
  poweredBy: 'Needletail',
  site: 'wavey.io',
} as const;

export const HOSTS = {
  site: 'https://wavey.io',
  app: 'https://app.wavey.io',
  api: 'https://api.wavey.io',
} as const;

/** Path prefix of the current API version. */
export const API_VERSION = 'v1';

/** Session cookie for the dashboard (HttpOnly, Secure, SameSite=Lax, Domain=.wavey.io). */
export const SESSION_COOKIE = 'wavey_session';
export const SESSION_TTL_S = 14 * 24 * 3600;

export const HEADERS = {
  authorization: 'Authorization',
  requestId: 'X-Request-Id',
  /** Webhook deliveries: content type of the body. */
  webhookContentType: 'application/webhook+json',
} as const;

/**
 * Environment variables read by the server SDK, the CLI and the publisher,
 * in the familiar URL, key and secret trio. Explicit
 * arguments win over these.
 */
export const ENV = {
  url: 'WAVEY_URL',
  apiKey: 'WAVEY_API_KEY',
  apiSecret: 'WAVEY_API_SECRET',
  /** CLI personal token (`wvp_...`), an alternative to key + secret. */
  token: 'WAVEY_TOKEN',
  /** Agent: where it keeps its key and per-cloud state. */
  agentHome: 'WAVEY_AGENT_HOME',
} as const;

export const LIMITS = {
  /** Access tokens: default and maximum lifetime (PLAN section 3). */
  tokenDefaultTtlS: 6 * 3600,
  tokenMaxTtlS: 24 * 3600,
  /** Admin tokens the SDK mints for its own API calls. */
  adminTokenTtlS: 10 * 60,
  /** Clock skew allowed when checking nbf/exp. */
  clockLeewayS: 60,
  /** Webhook JWTs are valid this long after signing. */
  webhookTokenTtlS: 5 * 60,
  enrolmentTokenTtlS: 3600,
  /** Agent posts one snapshot per cloud this often. */
  telemetryIntervalS: 5,
  /** Agent heartbeat interval; the API alerts after 3 missed beats. */
  heartbeatIntervalS: 15,
  /** Long-poll wait for `GET /v1/agent/jobs/next?wait=`. */
  jobPollMaxWaitS: 25,
  /** Listener SDK beacons this often. */
  listenerStatsIntervalS: 5,
  /** Lists: default and maximum page size. */
  listDefaultLimit: 50,
  listMaxLimit: 200,
  /** Largest JSON body the API accepts (telemetry included). */
  maxBodyBytes: 1024 * 1024,
  /** Log lines and events per agent post. */
  maxLogLinesPerPost: 500,
  maxEventsPerPost: 100,
  maxListenerStatsPerPost: 20,
} as const;

/** Names: projects slugs, stream names, cloud names. */
export const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,62}$/;
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
/** Identities in access tokens: printable, no control characters, 1 to 128 chars. */
export const IDENTITY_RE = /^[^\u0000-\u001f\u007f]{1,128}$/;

export function isValidName(value: unknown): value is string {
  return typeof value === 'string' && NAME_RE.test(value);
}

export function isValidSlug(value: unknown): value is string {
  return typeof value === 'string' && SLUG_RE.test(value);
}

/** Makes a slug from a display name; may return '' when nothing usable is left. */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
}
