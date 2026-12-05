// Shapes shared by every endpoint: errors, lists, deletions.
//
// Conventions:
// - JSON bodies, snake_case fields.
// - Resource timestamps are ISO 8601 UTC strings (`IsoTime`); telemetry and
//   metrics use ms since the epoch (`ts_ms`, `from_ms`).
// - Errors: `{"error": {"code", "message"}}` with the HTTP status from ERROR_STATUS.
// - Lists: `{"items": [...], "next": <cursor> | null}`; pass `?cursor=<next>&limit=`.
// - Every response carries `X-Request-Id`.

/** ISO 8601 UTC, e.g. "2026-11-24T10:00:00.000Z". */
export type IsoTime = string;

export const ERROR_STATUS = {
  bad_request: 400,
  invalid_body: 400,
  turnstile_failed: 400,
  invite_invalid: 400,
  unauthorized: 401,
  invalid_token: 401,
  token_expired: 401,
  forbidden: 403,
  origin_not_allowed: 403,
  not_found: 404,
  conflict: 409,
  cloud_busy: 409,
  payload_too_large: 413,
  quota_exceeded: 429,
  rate_limited: 429,
  internal: 500,
  not_implemented: 501,
  no_capacity: 503,
  unavailable: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export interface ApiErrorBody {
  code: ErrorCode;
  message: string;
  /**
   * Field problems for invalid_body (a list of strings), or other structured
   * detail (an object). A few documented invalid_body answers send an object
   * instead (e.g. WatchdogLimitDetails), with the list as its `problems`;
   * read errorProblems() for the list either way.
   */
  details?: Record<string, unknown> | string[];
}

export interface ApiError {
  error: ApiErrorBody;
}

/**
 * `details` of a `conflict` (409) refusing a request because the cloud's agent
 * lacks a capability it needs (e.g. 'scale_regions' for a scale over several
 * regions in one job): upgrade the agent, or do it the older way. The code
 * stays `conflict` so clients that check for it keep working; tell this case
 * apart by `details.reason === 'agent_outdated'`.
 */
export interface AgentOutdatedDetails {
  reason: 'agent_outdated';
  /** The AgentCapabilities flag the agent does not report, e.g. 'scale_regions'. */
  capability: string;
  agent_id: string | null;
  agent_name: string | null;
}

/**
 * `details` of the 404 `not_found` for a method and path the API does not
 * have (wave 8), whoever asks: "no route for GET /v1/…". This is what an
 * older API answers a newer endpoint, so a client can fall back on it (e.g.
 * from project events to each cloud's events) without matching the message.
 * The code and message are unchanged; a missing resource ("project not
 * found", "cloud not found") has no `details.reason`. APIs before wave 8 send
 * no details here: isNoRouteError also reads their message.
 */
export interface NoRouteDetails {
  reason: 'no_route';
  /** The request's method, e.g. 'GET'. */
  method: string;
  /** The request's path, e.g. '/v1/projects/prj_…/events'. */
  path: string;
}

/**
 * Whether an error is the API's "no route" 404 (NoRouteDetails): its
 * `details.reason` is 'no_route', or (an API before wave 8) its code is
 * not_found and its message starts "no route for ". False for any other
 * 404, such as a missing project or cloud. It does not see the HTTP status:
 * where you have it, use isNoRouteResponse(status, body) (wave 9), which is
 * false for any status but 404.
 */
export function isNoRouteError(e: { code?: string; message?: string; details?: unknown } | null | undefined): boolean {
  if (!e) return false;
  const d = e.details;
  if (typeof d === 'object' && d !== null && !Array.isArray(d) && (d as Record<string, unknown>)['reason'] === 'no_route') return true;
  return e.code === 'not_found' && typeof e.message === 'string' && e.message.startsWith('no route for ');
}

/**
 * Whether an HTTP answer is the API's "no route" 404 (wave 9): `status` must
 * be 404, and `body` the parsed answer (`{error: {...}}`) or its error
 * object, which isNoRouteError checks. A body with `details.reason`
 * 'no_route' or a "no route for " message under any other status (a proxy,
 * a 500 that quotes one) never matches. Prefer it to isNoRouteError wherever
 * the status is known.
 */
export function isNoRouteResponse(status: number, body: unknown): boolean {
  if (status !== 404) return false;
  const e = isApiError(body) ? body.error : body;
  if (typeof e !== 'object' || e === null || Array.isArray(e)) return false;
  return isNoRouteError(e as { code?: string; message?: string; details?: unknown });
}

export function apiError(code: ErrorCode, message: string, details?: ApiErrorBody['details']): ApiError {
  return { error: { code, message, ...(details !== undefined ? { details } : {}) } };
}

/**
 * The problems an error lists: `details` when it is a list of strings,
 * `details.problems` when it is an object with that list, else [message].
 */
export function errorProblems(e: Pick<ApiErrorBody, 'message' | 'details'>): string[] {
  const d = e.details;
  const list = Array.isArray(d) ? d : d && typeof d === 'object' && Array.isArray(d['problems']) ? (d['problems'] as unknown[]) : null;
  return list && list.length > 0 && list.every((x) => typeof x === 'string') ? (list as string[]) : [e.message];
}

export function isApiError(value: unknown): value is ApiError {
  if (typeof value !== 'object' || value === null) return false;
  const e = (value as { error?: unknown }).error;
  return typeof e === 'object' && e !== null && typeof (e as { code?: unknown }).code === 'string' && typeof (e as { message?: unknown }).message === 'string';
}

export interface List<T> {
  items: T[];
  /** Opaque cursor for the next page; null on the last page. */
  next: string | null;
}

export interface ListQuery {
  cursor?: string;
  /** Default LIMITS.listDefaultLimit, at most LIMITS.listMaxLimit. */
  limit?: number;
}

export interface Deleted {
  id: string;
  deleted: true;
}

export interface Ok {
  ok: true;
}
