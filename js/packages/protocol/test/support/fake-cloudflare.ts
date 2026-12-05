// An in-memory Cloudflare DNS API (zones/{zone}/dns_records) as a fetch
// function, for tests of the API's DNS endpoints and the agent's DNS
// providers. It checks the bearer token and zone id, supports the list
// filters the client uses (type, name.endswith, name, pagination), and keeps
// a log of every call so tests can assert that nothing outside a run's
// subdomain was touched.

export interface FakeRecord {
  id: string;
  type: string;
  name: string;
  content: string;
  ttl: number;
  proxied: boolean;
  comment: string | null;
  created_on: string;
}

export interface FakeCall {
  method: string;
  path: string;
  name?: string;
}

export class FakeCloudflare {
  readonly records = new Map<string, FakeRecord>();
  readonly calls: FakeCall[] = [];
  private seq = 0;
  /** Fails the next N calls with HTTP 500 (retries). */
  failNext = 0;
  /** Page size the fake uses regardless of per_page (exercises pagination). */
  pageSize = 100;
  now = () => new Date().toISOString();

  constructor(
    readonly token = 'cf-test-token-0123456789',
    readonly zoneId = '0123456789abcdef0123456789abcdef',
  ) {}

  seed(type: string, name: string, content: string, createdOn?: string): FakeRecord {
    const r: FakeRecord = { id: this.nextId(), type, name, content, ttl: 1, proxied: false, comment: null, created_on: createdOn ?? this.now() };
    this.records.set(r.id, r);
    return r;
  }

  byName(name: string): FakeRecord[] {
    return [...this.records.values()].filter((r) => r.name === name);
  }

  writes(): FakeCall[] {
    return this.calls.filter((c) => c.method !== 'GET');
  }

  private nextId(): string {
    this.seq += 1;
    return `rec${String(this.seq).padStart(29, '0')}`;
  }

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    const json = (status: number, v: unknown) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
    const fail = (status: number, code: number, message: string) => json(status, { success: false, errors: [{ code, message }], messages: [], result: null });
    const m = /^\/client\/v4\/zones\/([^/]+)\/dns_records(?:\/([^/]+))?$/.exec(url.pathname);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    this.calls.push({ method, path: url.pathname + url.search, ...(typeof body?.['name'] === 'string' ? { name: body['name'] as string } : {}) });
    if (url.origin !== 'https://api.cloudflare.com' || !m) return fail(404, 7000, 'No route for that URI');
    if (headers.get('authorization') !== `Bearer ${this.token}`) return fail(403, 10000, 'Authentication error');
    if (m[1] !== this.zoneId) return fail(403, 10000, 'Authentication error');
    if (this.failNext > 0) {
      this.failNext -= 1;
      return fail(500, 10001, 'service unavailable');
    }
    const id = m[2];
    if (method === 'GET' && !id) {
      const type = url.searchParams.get('type');
      const endsWith = url.searchParams.get('name.endswith');
      const exact = url.searchParams.get('name');
      const all = [...this.records.values()]
        .filter((r) => (!type || r.type === type) && (!endsWith || r.name.endsWith(endsWith)) && (!exact || r.name === exact))
        .sort((a, b) => a.id.localeCompare(b.id));
      const per = Math.min(this.pageSize, Number(url.searchParams.get('per_page') ?? '100'));
      const page = Number(url.searchParams.get('page') ?? '1');
      const items = all.slice((page - 1) * per, page * per);
      return json(200, { success: true, errors: [], messages: [], result: items, result_info: { page, per_page: per, count: items.length, total_count: all.length, total_pages: Math.max(1, Math.ceil(all.length / per)) } });
    }
    if (method === 'POST' && !id) {
      if (!body || typeof body['name'] !== 'string' || typeof body['content'] !== 'string' || typeof body['type'] !== 'string') return fail(400, 9000, 'bad record');
      if (!(body['name'] as string).endsWith('wavey.io')) return fail(400, 9005, 'name is outside the zone');
      if (body['type'] === 'A' && [...this.records.values()].some((r) => r.type === 'A' && r.name === body['name'] && r.content === body['content'])) {
        return fail(400, 81058, 'An identical record already exists.');
      }
      const r: FakeRecord = {
        id: this.nextId(),
        type: body['type'] as string,
        name: body['name'] as string,
        content: body['content'] as string,
        ttl: Number(body['ttl'] ?? 1),
        proxied: body['proxied'] === true,
        comment: typeof body['comment'] === 'string' ? (body['comment'] as string) : null,
        created_on: this.now(),
      };
      this.records.set(r.id, r);
      return json(200, { success: true, errors: [], messages: [], result: r });
    }
    if (id && (method === 'PUT' || method === 'DELETE')) {
      const r = this.records.get(id);
      if (!r) return fail(404, 81044, 'Record does not exist.');
      if (method === 'DELETE') {
        this.records.delete(id);
        return json(200, { success: true, errors: [], messages: [], result: { id } });
      }
      const next: FakeRecord = {
        ...r,
        type: String(body?.['type'] ?? r.type),
        name: String(body?.['name'] ?? r.name),
        content: String(body?.['content'] ?? r.content),
        ttl: Number(body?.['ttl'] ?? r.ttl),
        proxied: body?.['proxied'] === true,
        comment: typeof body?.['comment'] === 'string' ? (body['comment'] as string) : r.comment,
      };
      this.records.set(id, next);
      return json(200, { success: true, errors: [], messages: [], result: next });
    }
    return fail(405, 7001, 'Method not allowed');
  };
}
