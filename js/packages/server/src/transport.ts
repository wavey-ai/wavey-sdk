// One HTTP client for every endpoint in the protocol's ENDPOINTS table.
// Credentials: an API key and secret (the transport mints a short-lived
// admin token and reuses it until a minute before it expires), or a bearer
// token given as is (a CLI personal token `wvp_...` or a pre-minted JWT).

import {
  ENDPOINTS,
  ENV,
  HEADERS,
  LIMITS,
  buildQuery,
  createAccessToken,
  endpointPath,
  isApiError,
  nowSeconds,
  type EndpointBody,
  type EndpointName,
  type EndpointParams,
  type EndpointQuery,
  type EndpointResponse,
} from '@wavey/protocol';
import { readEnv, resolveUrl } from './env';
import { WaveyApiError } from './errors';

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface ClientOptions {
  /** API base URL; default WAVEY_URL, else https://api.wavey.io. */
  url?: string;
  /** Default WAVEY_API_KEY. */
  apiKey?: string;
  /** Default WAVEY_API_SECRET. */
  apiSecret?: string;
  /** A bearer token used as is instead of key + secret (default WAVEY_TOKEN when no key is set). */
  token?: string;
  /** Project id or slug. With an API key the key's own project is found by itself. */
  project?: string;
  /** Request timeout, ms (default 30 s). */
  timeoutMs?: number;
  /** Custom fetch (tests, proxies). */
  fetch?: FetchLike;
  /** Extra headers on every request (e.g. Cookie for a dashboard session). */
  headers?: Record<string, string>;
  /** Identity in minted admin tokens (default "server-sdk"). */
  identity?: string;
}

export interface CallInit<K extends EndpointName> {
  query?: EndpointQuery<K>;
  body?: EndpointBody<K>;
  signal?: AbortSignal;
}

type Auth = { kind: 'keys'; apiKey: string; apiSecret: string } | { kind: 'bearer'; token: string } | { kind: 'none' };

export class Transport {
  readonly url: string;
  readonly project: string | undefined;
  private readonly auth: Auth;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;
  private readonly headers: Record<string, string>;
  private readonly identity: string;
  private admin: { token: string; exp: number } | null = null;

  constructor(options: ClientOptions = {}) {
    this.url = resolveUrl(options.url);
    this.project = options.project;
    const apiKey = options.apiKey ?? (options.token ? undefined : readEnv(ENV.apiKey));
    const apiSecret = options.apiSecret ?? (options.token ? undefined : readEnv(ENV.apiSecret));
    const token = options.token ?? (apiKey ? undefined : readEnv(ENV.token));
    if (apiKey && apiSecret) this.auth = { kind: 'keys', apiKey, apiSecret };
    else if (token) this.auth = { kind: 'bearer', token };
    else if (apiKey || apiSecret) throw new TypeError('both an API key and an API secret are needed');
    else this.auth = { kind: 'none' };
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.headers = options.headers ?? {};
    this.identity = options.identity ?? 'server-sdk';
  }

  /** Which credentials this transport sends. */
  get authKind(): Auth['kind'] {
    return this.auth.kind;
  }

  /** The API key id, when key + secret are configured. */
  get apiKey(): string | undefined {
    return this.auth.kind === 'keys' ? this.auth.apiKey : undefined;
  }

  private async authorization(): Promise<string | undefined> {
    if (this.auth.kind === 'bearer') return `Bearer ${this.auth.token}`;
    if (this.auth.kind === 'none') return undefined;
    const now = nowSeconds();
    if (!this.admin || this.admin.exp - now < 60) {
      const ttl = LIMITS.adminTokenTtlS;
      const token = await createAccessToken({
        keyId: this.auth.apiKey,
        secret: this.auth.apiSecret,
        identity: this.identity,
        grants: { admin: true },
        ttlS: ttl,
        nowS: now,
      });
      this.admin = { token, exp: now + ttl };
    }
    return `Bearer ${this.admin.token}`;
  }

  /** Calls one endpoint by name; returns the parsed JSON response or throws WaveyApiError. */
  async call<K extends EndpointName>(name: K, params: EndpointParams<K>, init: CallInit<K> = {}): Promise<EndpointResponse<K>> {
    const def = ENDPOINTS[name];
    for (const [k, v] of Object.entries(params as Record<string, unknown>)) {
      // fetch resolves dot segments: DELETE .../streams/.. would become DELETE /v1/projects/{p}.
      if (v === '.' || v === '..') throw new TypeError(`bad ${k}: "${String(v)}"`);
    }
    const path = endpointPath(name, params) + buildQuery(init.query as object | undefined);
    const headers: Record<string, string> = { Accept: 'application/json', ...this.headers };
    const auth = await this.authorization();
    if (auth) headers[HEADERS.authorization] = auth;
    let body: string | undefined;
    if (init.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(init.body);
    }
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    let res: Response;
    try {
      res = await this.fetchImpl(this.url + path, { method: def.method, headers, ...(body !== undefined ? { body } : {}), signal });
    } catch (e) {
      if (timeout.aborted) throw new WaveyApiError('timeout', `${def.method} ${path}: no answer in ${this.timeoutMs} ms`, 0);
      if (init.signal?.aborted) throw e;
      throw new WaveyApiError('network_error', `${def.method} ${path}: ${(e as Error).message}`, 0);
    }
    const requestId = res.headers.get(HEADERS.requestId) ?? undefined;
    const text = await res.text();
    let json: unknown = undefined;
    if (text.length > 0) {
      try {
        json = JSON.parse(text);
      } catch {
        throw new WaveyApiError('bad_response', `${def.method} ${path}: HTTP ${res.status}, body is not JSON`, res.status, text.slice(0, 200), requestId);
      }
    }
    if (!res.ok) {
      if (isApiError(json)) throw new WaveyApiError(json.error.code, json.error.message, res.status, json.error.details, requestId);
      throw new WaveyApiError('bad_response', `${def.method} ${path}: HTTP ${res.status}`, res.status, undefined, requestId);
    }
    return json as EndpointResponse<K>;
  }
}

/** Every item of a paginated list, following `next` cursors. */
export async function* paginate<T>(page: (cursor: string | undefined) => Promise<{ items: T[]; next: string | null }>): AsyncGenerator<T> {
  let cursor: string | undefined;
  do {
    const res = await page(cursor);
    yield* res.items;
    cursor = res.next ?? undefined;
  } while (cursor);
}

/** Collects an async iterable into an array. */
export async function collect<T>(iter: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iter) out.push(item);
  return out;
}
