// POST /v1/listen: trade an access token (listen grant) for edges.

import { isApiError, type ListenRequest, type ListenResponse } from '@wavey/protocol';
import { ListenerError, errorMessage } from './errors';
import { clockOffsetMs } from './stats';

export interface ListenResult {
  response: ListenResponse;
  /** Add to Date.now() to get the API's clock; 0 when the API sent no time. */
  clockOffsetMs: number;
  clockCorrected: boolean;
}

export function listenUrl(base: string): string {
  return `${base.replace(/\/+$/, '')}/v1/listen`;
}

export function listenResponseProblems(value: unknown): string[] {
  const out: string[] = [];
  if (typeof value !== 'object' || value === null) return ['answer is not an object'];
  const v = value as Record<string, unknown>;
  for (const k of ['session_id', 'stats_url', 'stats_key']) if (typeof v[k] !== 'string') out.push(`${k} must be a string`);
  if (typeof v['stats_interval_s'] !== 'number') out.push('stats_interval_s must be a number');
  if (typeof v['ttl_s'] !== 'number') out.push('ttl_s must be a number');
  const stream = v['stream'] as Record<string, unknown> | undefined;
  if (typeof stream !== 'object' || stream === null) out.push('stream must be an object');
  else {
    if (typeof stream['codec'] !== 'string') out.push('stream.codec must be a string');
    for (const k of ['frame_us', 'channels', 'sample_rate']) if (typeof stream[k] !== 'number') out.push(`stream.${k} must be a number`);
  }
  if (!Array.isArray(v['edges'])) out.push('edges must be an array');
  else
    (v['edges'] as unknown[]).forEach((e, i) => {
      const edge = e as Record<string, unknown> | null;
      if (typeof edge !== 'object' || edge === null || typeof edge['node'] !== 'string') out.push(`edges[${i}].node must be a string`);
      else if (typeof edge['lanes'] !== 'object' || edge['lanes'] === null) out.push(`edges[${i}].lanes must be an object`);
    });
  return out;
}

export async function requestListen(
  base: string,
  token: string,
  body: ListenRequest,
  fetchImpl: typeof fetch,
  now: () => number = Date.now,
  signal?: AbortSignal,
): Promise<ListenResult> {
  const started = now();
  let response: Response;
  try {
    response = await fetchImpl(listenUrl(base), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    throw new ListenerError('listen_failed', `could not reach ${listenUrl(base)}: ${errorMessage(error)}`, { cause: error });
  }
  const ended = now();
  const json = (await response.json().catch(() => undefined)) as unknown;
  if (!response.ok) {
    const message = isApiError(json) ? `${json.error.code}: ${json.error.message}` : `HTTP ${response.status}`;
    const code = response.status === 401 || response.status === 403 ? 'unauthorized' : response.status === 404 ? 'not_found' : 'listen_failed';
    throw new ListenerError(code, `listen refused: ${message}`, { status: response.status });
  }
  const problems = listenResponseProblems(json);
  if (problems.length) throw new ListenerError('listen_failed', `listen answer is malformed: ${problems.join('; ')}`);
  const listen = json as ListenResponse;
  const serverTime = listen.server_time_ms;
  return {
    response: listen,
    clockOffsetMs: typeof serverTime === 'number' ? clockOffsetMs(serverTime, started, ended) : 0,
    clockCorrected: typeof serverTime === 'number',
  };
}
