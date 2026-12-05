import { describe, expect, it } from 'vitest';
import { newApiKeyId, newApiSecret, verifyAccessToken } from '@wavey/protocol';
import { CloudClient, ProjectClient, StreamClient, Transport, WaveyApi, WaveyApiError, WebhookClient, beyondAgentDeployLimit, isAgentWatchdogLimitDetails, isWatchdogLimitDetails, problems } from '../src';

interface Seen {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

function fakeFetch(answer: (req: Seen) => { status?: number; json?: unknown }) {
  const seen: Seen[] = [];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const req: Seen = {
      method: String(init.method),
      url,
      headers: init.headers as Record<string, string>,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    seen.push(req);
    const a = answer(req);
    return new Response(a.json === undefined ? '' : JSON.stringify(a.json), {
      status: a.status ?? 200,
      headers: { 'X-Request-Id': 'req_1' },
    });
  };
  return { fetch, seen };
}

const key = newApiKeyId();
const secret = newApiSecret();

describe('Transport', () => {
  it('sends a minted admin token and reuses it', async () => {
    const { fetch, seen } = fakeFetch(() => ({ json: { items: [], next: null } }));
    const t = new Transport({ url: 'https://api.example.test/', apiKey: key, apiSecret: secret, fetch });
    await t.call('projectList', {});
    await t.call('projectList', {}, { query: { limit: 5 } });
    expect(seen[0]?.url).toBe('https://api.example.test/v1/projects');
    expect(seen[1]?.url).toBe('https://api.example.test/v1/projects?limit=5');
    const auth = seen[0]?.headers.Authorization ?? '';
    expect(auth).toMatch(/^Bearer /);
    expect(seen[1]?.headers.Authorization).toBe(auth);
    const claims = await verifyAccessToken(auth.slice(7), secret);
    expect(claims.grants).toEqual({ admin: true });
    expect(claims.exp - claims.nbf).toBe(600);
  });

  it('sends a bearer token as is', async () => {
    const { fetch, seen } = fakeFetch(() => ({ json: { ok: true } }));
    await new Transport({ url: 'https://a.test', token: 'wvp_abc', fetch }).call('logout', {});
    expect(seen[0]?.headers.Authorization).toBe('Bearer wvp_abc');
  });

  it('maps API errors with code, status and request id', async () => {
    const { fetch } = fakeFetch(() => ({ status: 409, json: { error: { code: 'cloud_busy', message: 'a job is running' } } }));
    const t = new Transport({ url: 'https://a.test', token: 't', fetch });
    const err = await t.call('projectGet', { project: 'p' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WaveyApiError);
    expect(err).toMatchObject({ code: 'cloud_busy', status: 409, requestId: 'req_1', message: 'a job is running' });
  });

  it('reports non-JSON and network failures', async () => {
    const bad = new Transport({ url: 'https://a.test', token: 't', fetch: async () => new Response('<html>', { status: 502 }) });
    await expect(bad.call('me', {})).rejects.toMatchObject({ code: 'bad_response', status: 502 });
    const down = new Transport({ url: 'https://a.test', token: 't', fetch: async () => Promise.reject(new TypeError('ECONNREFUSED')) });
    await expect(down.call('me', {})).rejects.toMatchObject({ code: 'network_error', status: 0 });
  });

  it('refuses dot-segment path parameters (fetch would climb to the parent route)', async () => {
    const { fetch, seen } = fakeFetch(() => ({ json: { id: 'x', deleted: true } }));
    const streams = new StreamClient({ url: 'https://api.example.test', token: 't', project: 'prj_1', fetch });
    await expect(streams.delete('..')).rejects.toThrow(/bad stream/);
    await expect(streams.get('.')).rejects.toThrow(/bad stream/);
    expect(seen).toHaveLength(0);
  });

  it('refuses half a key pair and bad URLs', () => {
    expect(() => new Transport({ url: 'https://a.test', apiKey: key })).toThrow(/both/);
    expect(() => new Transport({ url: 'ftp://x' })).toThrow(/http/);
  });
});

describe('service clients', () => {
  it('find the key’s only project, then call project-scoped routes', async () => {
    const { fetch, seen } = fakeFetch((req) => {
      if (req.url.endsWith('/v1/projects?limit=2')) return { json: { items: [{ id: 'prj_1' }], next: null } };
      return { json: { items: [], next: null } };
    });
    const streams = new StreamClient('https://a.test', key, secret, { fetch });
    await streams.list();
    await streams.list({ status: 'live' });
    expect(seen.map((s) => s.url)).toEqual([
      'https://a.test/v1/projects?limit=2',
      'https://a.test/v1/projects/prj_1/streams',
      'https://a.test/v1/projects/prj_1/streams?status=live',
    ]);
  });

  it('ask for a project when the credentials see several', async () => {
    const { fetch } = fakeFetch(() => ({ json: { items: [{ id: 'a' }, { id: 'b' }], next: 'c' } }));
    const streams = new StreamClient({ url: 'https://a.test', token: 'wvp_x', fetch });
    await expect(streams.list()).rejects.toMatchObject({ code: 'project_required' });
  });

  it('build cloud calls with the right method, path and body', async () => {
    const { fetch, seen } = fakeFetch(() => ({ json: {} }));
    const clouds = new CloudClient({ url: 'https://a.test', token: 't', project: 'radio', fetch });
    await clouds.scale('cld_1', 'us-east', 3);
    await clouds.upgrade('cld_1', 'wave9-e641b51', 'edges');
    await clouds.teardown('cld_1', 'demo');
    await clouds.setCapacity('cld_1', []);
    await clouds.logs('cld_1', { after: 10, level: 'warn' });
    await clouds.metrics('cld_1', { series: ['listeners', 'p99'] });
    expect(seen.map((s) => `${s.method} ${s.url.replace('https://a.test', '')}`)).toEqual([
      'POST /v1/projects/radio/clouds/cld_1/scale',
      'POST /v1/projects/radio/clouds/cld_1/upgrade',
      'POST /v1/projects/radio/clouds/cld_1/teardown',
      'PUT /v1/projects/radio/clouds/cld_1/capacity',
      'GET /v1/projects/radio/clouds/cld_1/logs?after=10&level=warn',
      'GET /v1/projects/radio/clouds/cld_1/metrics?series=listeners%2Cp99',
    ]);
    expect(seen[0]?.body).toEqual({ region: 'us-east', edges: 3 });
    expect(seen[1]?.body).toEqual({ kit: 'wave9-e641b51', tier: 'edges' });
    expect(seen[2]?.body).toEqual({ confirm: 'demo' });
  });

  it('build the wave 2 calls: caps, watchdog, several regions, project jobs, stream metrics', async () => {
    const { fetch, seen } = fakeFetch(() => ({ json: {} }));
    const clouds = new CloudClient({ url: 'https://a.test', token: 't', project: 'radio', fetch });
    const streams = new StreamClient({ url: 'https://a.test', token: 't', project: 'radio', fetch });
    await clouds.update('cld_1', { caps: { max_hourly_usd: 2 } });
    await clouds.watchdog('cld_1', 2.5);
    await clouds.scale('cld_1', [{ region: 'us-east', edges: 3 }, { region: 'gb-lon', edges: 2 }]);
    await clouds.scale('cld_1', [{ region: 'us-east', edges: 2 }], 'other');
    await clouds.projectJobs({ status: ['active', 'failed'], run_id: 'wv12345678', cloud: 'main' });
    await clouds.projectJob('job_1');
    await streams.metrics('main', { series: ['listeners', 'p99'], from: 1 });
    expect(seen.map((s) => `${s.method} ${s.url.replace('https://a.test', '')}`)).toEqual([
      'PATCH /v1/projects/radio/clouds/cld_1',
      'POST /v1/projects/radio/clouds/cld_1/watchdog',
      'POST /v1/projects/radio/clouds/cld_1/scale',
      'POST /v1/projects/other/clouds/cld_1/scale',
      'GET /v1/projects/radio/jobs?status=active%2Cfailed&run_id=wv12345678&cloud=main',
      'GET /v1/projects/radio/jobs/job_1',
      'GET /v1/projects/radio/streams/main/metrics?series=listeners%2Cp99&from=1',
    ]);
    expect(seen[0]?.body).toEqual({ caps: { max_hourly_usd: 2 } });
    expect(seen[1]?.body).toEqual({ hours: 2.5 });
    expect(seen[2]?.body).toEqual({ regions: [{ region: 'us-east', edges: 3 }, { region: 'gb-lon', edges: 2 }] });
    await expect(clouds.scale('cld_1', 'us-east', 'x' as unknown as number)).rejects.toThrow(TypeError);
  });

  it('build the wave 3 calls: project quota, a run’s jobs of one cloud, stall series', async () => {
    const quota = { project_id: 'radio', scope: 'hosted', cloud_caps: { max_nodes: 40, max_hourly_usd: 1 } };
    const { fetch, seen } = fakeFetch((req) => ({ json: req.url.endsWith('/quota') ? quota : { items: [], next: null } }));
    const projects = new ProjectClient({ url: 'https://a.test', token: 't', project: 'radio', fetch });
    const clouds = new CloudClient({ url: 'https://a.test', token: 't', project: 'radio', fetch });
    expect((await projects.quota()).cloud_caps).toEqual({ max_nodes: 40, max_hourly_usd: 1 });
    await projects.quota('other');
    await clouds.jobs('cld_1', { run_id: 'wv12345678', status: 'active' });
    await new StreamClient({ url: 'https://a.test', token: 't', project: 'radio', fetch }).metrics('main', { series: ['listeners'], stall_series: ['underruns', 'stall_ms'] });
    expect(seen.map((s) => `${s.method} ${s.url.replace('https://a.test', '')}`)).toEqual([
      'GET /v1/projects/radio/quota',
      'GET /v1/projects/other/quota',
      'GET /v1/projects/radio/clouds/cld_1/jobs?run_id=wv12345678&status=active',
      'GET /v1/projects/radio/streams/main/metrics?series=listeners&stall_series=underruns%2Cstall_ms',
    ]);
  });

  it('wave 4: problems(e) of a WaveyApiError, the watchdog limit guard, listener stalls and cloud_name', async () => {
    const message = 'a lab lives at most 6 h from its run’s start, so until 2026-11-26T20:00:00.000Z; ask for at most 1.5 h';
    const limit = { reason: 'beyond_lab_life', watchdog_deadline_max: '2026-11-26T20:00:00.000Z', max_hours: 1.5, lab_life_hours: 6, problems: [message] };
    const { fetch, seen } = fakeFetch((req) => {
      if (req.url.endsWith('/watchdog')) return { status: 400, json: { error: { code: 'invalid_body', message, details: limit } } };
      if (req.url.endsWith('/scale')) return { status: 400, json: { error: { code: 'invalid_body', message: 'body is invalid', details: ['edges must be 1..10', 'region is unknown'] } } };
      if (req.url.includes('/jobs')) return { json: { items: [{ id: 'job_1', cloud_name: 'main' }], next: null } };
      return { json: { stream_id: 'str_1', total: 0, by_region: [], by_lane: [], items: [], next: null, stalls: { listeners: 2, listeners_stalled: 1 } } };
    });
    const clouds = new CloudClient({ url: 'https://a.test', token: 't', project: 'radio', fetch });
    const caught = await clouds.watchdog('cld_1', 4).catch((e: unknown) => e);
    expect(caught).toBeInstanceOf(WaveyApiError);
    expect(problems(caught)).toEqual([message]);
    const d = (caught as WaveyApiError).details;
    expect(isWatchdogLimitDetails(d)).toBe(true);
    if (isWatchdogLimitDetails(d)) expect(d.max_hours).toBe(1.5);
    const listed = await clouds.scale('cld_1', 'us-east', 99).catch((e: unknown) => e);
    expect(problems(listed)).toEqual(['edges must be 1..10', 'region is unknown']);
    expect(isWatchdogLimitDetails((listed as WaveyApiError).details)).toBe(false);
    expect(isWatchdogLimitDetails({ ...limit, max_hours: 'x' })).toBe(false);
    expect(problems(new Error('boom'))).toEqual(['boom']);
    expect(problems('plain')).toEqual(['plain']);
    // Listener stalls on asking; the cloud's own jobs name it.
    const audience = await new StreamClient({ url: 'https://a.test', token: 't', project: 'radio', fetch }).listeners('main', { stalls: true });
    expect(audience.stalls?.listeners_stalled).toBe(1);
    expect((await clouds.jobs('cld_1')).items[0]?.cloud_name).toBe('main');
    expect(seen.map((s) => `${s.method} ${s.url.replace('https://a.test', '')}`).slice(-2)).toEqual(['GET /v1/projects/radio/streams/main/listeners?stalls=true', 'GET /v1/projects/radio/clouds/cld_1/jobs']);
  });

  it('wave 5: a job’s own events since a time (ms or ISO)', async () => {
    const { fetch, seen } = fakeFetch(() => ({ json: { items: [{ id: 'evt_1', kind: 'scale_up', data: { job_id: 'job_7' } }], next: null } }));
    const clouds = new CloudClient({ url: 'https://a.test', token: 't', project: 'radio', fetch });
    const ev = await clouds.events('cld_1', { kind: 'scale_up', job_id: 'job_7', since: 1764176400000 });
    expect(ev.items[0]?.data?.['job_id']).toBe('job_7');
    await clouds.events('cld_1', { since: '2026-11-26T17:00:00Z' });
    expect(seen.map((s) => s.url.replace('https://a.test', ''))).toEqual([
      '/v1/projects/radio/clouds/cld_1/events?kind=scale_up&job_id=job_7&since=1764176400000',
      '/v1/projects/radio/clouds/cld_1/events?since=2026-11-26T17%3A00%3A00Z',
    ]);
  });

  it('wave 6: a deploy beyond the agent’s limit throws with AgentWatchdogLimitDetails', async () => {
    const details = { reason: 'beyond_agent_limit', watchdog_hours: 4, max_watchdog_hours: 3, agent_id: 'agt_1', agent_name: 'laptop', problems: ['watchdog_hours 4 is above ...'] };
    const { fetch } = fakeFetch(() => ({ status: 400, json: { error: { code: 'invalid_body', message: 'watchdog_hours 4 is above ...', details } } }));
    const clouds = new CloudClient({ url: 'https://a.test', token: 't', project: 'radio', fetch });
    const err = await clouds.deploy('cld_1', { watchdog_hours: 4 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WaveyApiError);
    expect(isAgentWatchdogLimitDetails((err as WaveyApiError).details)).toBe(true);
    expect(isWatchdogLimitDetails((err as WaveyApiError).details)).toBe(false);
    expect(problems(err)).toEqual(['watchdog_hours 4 is above ...']);
    expect([beyondAgentDeployLimit(3, 3), beyondAgentDeployLimit(4, 3), beyondAgentDeployLimit(4, null)]).toEqual([false, true, false]);
  });

  it('wave 6: project-wide events of a job, bounded by since and until', async () => {
    const { fetch, seen } = fakeFetch(() => ({ json: { items: [{ id: 'evt_1', kind: 'scale_up', cloud_id: 'cld_1', cloud_name: 'main', data: { job_id: 'job_7' } }], next: null } }));
    const clouds = new CloudClient({ url: 'https://a.test', token: 't', project: 'radio', fetch });
    const ev = await clouds.projectEvents({ job_id: 'job_7', since: 1764176400000, until: '2026-11-26T17:05:00.123Z' });
    expect(ev.items[0]?.cloud_name).toBe('main');
    await clouds.events('cld_1', { until: 1764176405123 });
    expect(seen.map((s) => s.url.replace('https://a.test', ''))).toEqual([
      '/v1/projects/radio/events?job_id=job_7&since=1764176400000&until=2026-11-26T17%3A05%3A00.123Z',
      '/v1/projects/radio/clouds/cld_1/events?until=1764176405123',
    ]);
  });

  it('wave 5: api.agents.get(id)', async () => {
    const { fetch, seen } = fakeFetch(() => ({ json: { id: 'agt_1', name: 'laptop', max_watchdog_hours: 4 } }));
    const api = new WaveyApi({ url: 'https://a.test', token: 'wvp_abc', fetch });
    expect((await api.agents.get('agt_1')).max_watchdog_hours).toBe(4);
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(['GET https://a.test/v1/agents/agt_1']);
    expect(api.agents.transport).toBe(api.transport);
  });

  it('resolves the project publicly, the same way the clients do', async () => {
    const { fetch, seen } = fakeFetch(() => ({ json: { items: [{ id: 'prj_only' }], next: null } }));
    const clouds = new CloudClient('https://a.test', key, secret, { fetch });
    expect(await clouds.project()).toBe('prj_only');
    expect(await clouds.project('explicit')).toBe('explicit');
    expect(await clouds.project()).toBe('prj_only');
    expect(seen).toHaveLength(1);
  });

  it('waits for a job until it is terminal, reporting progress', async () => {
    const states = ['queued', 'running', 'running', 'succeeded'];
    let i = 0;
    const { fetch } = fakeFetch(() => ({ json: { id: 'job_1', status: states[Math.min(i++, 3)], progress: null } }));
    const clouds = new CloudClient({ url: 'https://a.test', token: 't', project: 'p', fetch });
    const seen: string[] = [];
    const job = await clouds.waitForJob('c', 'job_1', { intervalMs: 1, onProgress: (j) => seen.push(j.status) });
    expect(job.status).toBe('succeeded');
    expect(seen).toEqual(['queued', 'running', 'succeeded']);
  });

  it('tails logs from the last id', async () => {
    const pages = [
      { items: [{ id: 1, line: 'a' }, { id: 2, line: 'b' }], last_id: 2 },
      { items: [{ id: 3, line: 'c' }], last_id: 3 },
    ];
    let n = 0;
    const { fetch, seen } = fakeFetch(() => ({ json: pages[Math.min(n++, 1)] }));
    const clouds = new CloudClient({ url: 'https://a.test', token: 't', project: 'p', fetch });
    const ac = new AbortController();
    const lines: string[] = [];
    for await (const l of clouds.tailLogs('c', { intervalMs: 1, signal: ac.signal })) {
      lines.push(l.line);
      if (lines.length === 3) ac.abort();
    }
    expect(lines).toEqual(['a', 'b', 'c']);
    expect(seen[1]?.url).toContain('after=2');
  });

  it('webhooks default key_id to the client key; WaveyApi shares one transport', async () => {
    const { fetch, seen } = fakeFetch(() => ({ json: {} }));
    const api = new WaveyApi({ url: 'https://a.test', apiKey: key, apiSecret: secret, project: 'p', fetch });
    await api.webhooks.create({ url: 'https://example.test/hook' });
    expect(seen[0]?.body).toEqual({ url: 'https://example.test/hook', key_id: key });
    expect(api.streams.transport).toBe(api.transport);
    await expect(new WebhookClient({ url: 'https://a.test', token: 't', project: 'p', fetch }).create({ url: 'https://x' })).rejects.toThrow(/key_id/);
    await new ProjectClient({ url: 'https://a.test', token: 't', fetch }).revokeKey('WK1', 'p');
    expect(seen.at(-1)?.method).toBe('DELETE');
  });
});
