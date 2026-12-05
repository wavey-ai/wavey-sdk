// Errors the listener raises. Every failure carries a stable code so an app
// can branch on it without parsing messages.

export type ListenerErrorCode =
  /** /v1/listen refused the token (401/403) or the stream (404). */
  | 'unauthorized'
  | 'not_found'
  /** /v1/listen failed for another reason (network, 5xx, malformed answer). */
  | 'listen_failed'
  /** No lane can play this stream in this browser (see the message). */
  | 'unsupported'
  /** The stream's codec needs a decoder this page does not have. */
  | 'decoder_unavailable'
  /** An edge failed and no other edge was left to try. */
  | 'no_edges'
  /** Media arrived but could not be parsed or decoded. */
  | 'media_error'
  /** Web Audio could not start (no AudioContext, or the worklet failed). */
  | 'audio_error'
  /** stop() was called. */
  | 'stopped';

export class ListenerError extends Error {
  readonly code: ListenerErrorCode;
  readonly status: number | undefined;
  override readonly cause: unknown;

  constructor(code: ListenerErrorCode, message: string, options: { status?: number; cause?: unknown } = {}) {
    super(message);
    this.name = 'ListenerError';
    this.code = code;
    this.status = options.status;
    this.cause = options.cause;
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError';
}
