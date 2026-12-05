// POST /v1/publish: ingest targets for a publish-grant token. While the
// agent opens the contributor's firewall for this address the API answers
// `ready: false` with `retry_after_s`; this waits until ready.

import { ENDPOINTS, isApiError, type PublishRequest, type PublishResponse } from '@wavey/protocol';

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export class PublishApiError extends Error {
  override readonly name = 'PublishApiError';
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface SessionOptions {
  fetch?: FetchLike;
  /** Give up waiting for `ready` after this long, ms (default 120 000). */
  readyTimeoutMs?: number;
  signal?: AbortSignal;
  onWaiting?: (retryAfterS: number) => void;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });

export async function requestPublish(url: string, token: string, body: PublishRequest, opts: SessionOptions = {}): Promise<PublishResponse> {
  const doFetch = opts.fetch ?? ((i, init) => fetch(i, init));
  const endpoint = url.replace(/\/+$/, '') + ENDPOINTS.publish.path;
  const deadline = Date.now() + (opts.readyTimeoutMs ?? 120_000);
  for (;;) {
    let res: Response;
    try {
      res = await doFetch(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
        signal: opts.signal ?? AbortSignal.timeout(30_000),
      });
    } catch (e) {
      throw new PublishApiError('network_error', `POST ${endpoint}: ${(e as Error).message}`, 0);
    }
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      throw new PublishApiError('bad_response', `POST ${endpoint}: HTTP ${res.status}, body is not JSON`, res.status);
    }
    if (!res.ok) {
      if (isApiError(json)) throw new PublishApiError(json.error.code, json.error.message, res.status);
      throw new PublishApiError('bad_response', `POST ${endpoint}: HTTP ${res.status}`, res.status);
    }
    const session = json as PublishResponse;
    if (session.ready) return session;
    const wait = Math.max(1, session.retry_after_s ?? 2);
    if (Date.now() + wait * 1000 > deadline) {
      throw new PublishApiError('unavailable', 'the ingest was not opened for this address in time', 503);
    }
    opts.onWaiting?.(wait);
    await sleep(wait * 1000, opts.signal);
  }
}
