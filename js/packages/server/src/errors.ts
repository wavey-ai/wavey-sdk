import { errorProblems, isNoRouteResponse, type ApiErrorBody, type ErrorCode } from '@wavey/protocol';

/** Codes the SDK adds to the API's own error codes. */
export type ClientErrorCode = 'network_error' | 'bad_response' | 'timeout' | 'project_required' | 'missing_credentials';

/** An error answer from api.wavey.io, or a failure to reach it. */
export class WaveyApiError extends Error {
  override readonly name = 'WaveyApiError';
  constructor(
    readonly code: ErrorCode | ClientErrorCode,
    message: string,
    /** HTTP status; 0 when no answer arrived. */
    readonly status: number,
    readonly details?: unknown,
    readonly requestId?: string,
  ) {
    super(message);
  }
}

/**
 * Whether `e` is the API's "no route" 404 (wave 9): a WaveyApiError whose
 * status is 404 and whose details or message say "no route"
 * (isNoRouteResponse). False for any other status, a missing resource, or
 * an error that is not a WaveyApiError.
 */
export function isNoRouteApiError(e: unknown): boolean {
  return e instanceof WaveyApiError && isNoRouteResponse(e.status, { code: e.code, message: e.message, details: e.details });
}

/**
 * The problems an error lists, for showing one per line: for a
 * WaveyApiError, its `details` when that is a list of strings, its
 * `details.problems` when that is an object with such a list (e.g.
 * WatchdogLimitDetails), else [message] (errorProblems of @wavey/protocol);
 * for another Error, [message]; for anything else, [String(e)].
 */
export function problems(e: unknown): string[] {
  if (e instanceof WaveyApiError) {
    const d = e.details;
    const details: ApiErrorBody['details'] = Array.isArray(d) || (typeof d === 'object' && d !== null) ? (d as ApiErrorBody['details']) : undefined;
    return errorProblems({ message: e.message, details });
  }
  if (e instanceof Error) return [e.message];
  return [String(e)];
}
