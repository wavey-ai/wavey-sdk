import { describe, expect, it } from 'vitest';
import {
  ENDPOINTS,
  ERROR_STATUS,
  JOB_KINDS,
  JOB_STEPS,
  PLACEHOLDER_RATES,
  PRICING_IS_PLACEHOLDER,
  WEBHOOK_EVENTS,
  apiError,
  buildPath,
  buildQuery,
  bytesToGb,
  canTransition,
  cloudSnapshotProblems,
  endpointPath,
  estimateCost,
  findEndpoint,
  isApiError,
  listenerStatsProblems,
  lossPpm,
  matchPath,
  percentile,
  slugify,
  type CloudSnapshot,
  type EndpointDef,
  type EndpointName,
  type ListenerStats,
} from '../src/index';

describe('endpoint table', () => {
  const entries = Object.entries(ENDPOINTS) as [EndpointName, EndpointDef][];

  it('has unique method + path pairs, all under /v1', () => {
    const seen = new Set<string>();
    for (const [, d] of entries) {
      const k = `${d.method} ${d.path}`;
      expect(seen.has(k), k).toBe(false);
      seen.add(k);
      expect(d.path.startsWith('/v1/')).toBe(true);
      expect(d.auth.length).toBeGreaterThan(0);
    }
  });

  it('covers every area in PLAN section 5', () => {
    const paths = entries.map(([, d]) => `${d.method} ${d.path}`);
    const required = [
      'POST /v1/auth/signup',
      'POST /v1/auth/login',
      'POST /v1/auth/logout',
      'GET /v1/me',
      'POST /v1/cli/tokens',
      'POST /v1/waitlist',
      'POST /v1/admin/invites',
      'GET /v1/admin/waitlist',
      'GET /v1/projects',
      'POST /v1/projects',
      'PATCH /v1/projects/{project}',
      'DELETE /v1/projects/{project}/keys/{key}',
      'POST /v1/projects/{project}/tokens',
      'GET /v1/projects/{project}/streams/{stream}/listeners',
      'POST /v1/projects/{project}/clouds/{cloud}/deploy',
      'POST /v1/projects/{project}/clouds/{cloud}/scale',
      'POST /v1/projects/{project}/clouds/{cloud}/upgrade',
      'POST /v1/projects/{project}/clouds/{cloud}/teardown',
      'PUT /v1/projects/{project}/clouds/{cloud}/capacity',
      'PUT /v1/projects/{project}/clouds/{cloud}/autoscale',
      'GET /v1/projects/{project}/clouds/{cloud}/live',
      'GET /v1/projects/{project}/clouds/{cloud}/metrics',
      'GET /v1/projects/{project}/clouds/{cloud}/nodes',
      'GET /v1/projects/{project}/clouds/{cloud}/events',
      'GET /v1/projects/{project}/clouds/{cloud}/logs',
      'GET /v1/projects/{project}/clouds/{cloud}/jobs',
      'GET /v1/projects/{project}/usage',
      'POST /v1/projects/{project}/webhooks/{webhook}/test',
      'GET /v1/projects/{project}/webhooks/{webhook}/deliveries',
      'POST /v1/agents/enrolments',
      'POST /v1/agent/enrol',
      'POST /v1/agent/heartbeat',
      'GET /v1/agent/jobs/next',
      'POST /v1/agent/jobs/{job}/progress',
      'POST /v1/agent/jobs/{job}/finish',
      'POST /v1/agent/telemetry',
      'POST /v1/agent/events',
      'POST /v1/agent/logs',
      'POST /v1/listen',
      'POST /v1/listen/stats',
      'POST /v1/publish',
    ];
    for (const r of required) expect(paths, r).toContain(r);
  });

  it('builds and matches paths', () => {
    expect(buildPath('/v1/projects/{project}/clouds/{cloud}', { project: 'prj_a', cloud: 'cld b' })).toBe('/v1/projects/prj_a/clouds/cld%20b');
    expect(endpointPath('cloudScale', { project: 'p', cloud: 'c' })).toBe('/v1/projects/p/clouds/c/scale');
    expect(() => buildPath('/v1/projects/{project}', { project: '' })).toThrow(/missing path parameter/);
    expect(matchPath('/v1/projects/{project}/streams/{stream}', '/v1/projects/p1/streams/main%2Fx')).toEqual({ project: 'p1', stream: 'main/x' });
    expect(matchPath('/v1/projects/{project}', '/v1/projects/p1/')).toEqual({ project: 'p1' });
    expect(matchPath('/v1/projects/{project}', '/v1/projects')).toBeNull();
  });

  it('routes method + path to the right endpoint, literals first', () => {
    expect(findEndpoint('GET', '/v1/agent/jobs/next')?.name).toBe('agentJobNext');
    expect(findEndpoint('POST', '/v1/agent/jobs/job_1/progress')).toEqual({ name: 'agentJobProgress', params: { job: 'job_1' } });
    expect(findEndpoint('get', '/v1/projects/p/clouds/c')?.name).toBe('cloudGet');
    expect(findEndpoint('DELETE', '/v1/projects/p/clouds/c')?.name).toBe('cloudDelete');
    expect(findEndpoint('PUT', '/v1/projects/p')).toBeNull();
  });

  it('serialises queries', () => {
    expect(buildQuery({ series: ['listeners', 'p99'], region: undefined, from: 5, active: true })).toBe('?series=listeners%2Cp99&from=5&active=true');
    expect(buildQuery({})).toBe('');
    expect(buildQuery(undefined)).toBe('');
  });
});

describe('errors', () => {
  it('maps codes to statuses and recognises the shape', () => {
    const e = apiError('not_found', 'no such stream');
    expect(isApiError(e)).toBe(true);
    expect(isApiError({ error: 'x' })).toBe(false);
    expect(ERROR_STATUS[e.error.code]).toBe(404);
    expect(ERROR_STATUS.not_implemented).toBe(501);
  });
});

describe('jobs', () => {
  it('allows only lifecycle transitions', () => {
    expect(canTransition('queued', 'claimed')).toBe(true);
    expect(canTransition('claimed', 'running')).toBe(true);
    expect(canTransition('claimed', 'queued')).toBe(true);
    expect(canTransition('running', 'succeeded')).toBe(true);
    expect(canTransition('succeeded', 'running')).toBe(false);
    expect(canTransition('queued', 'running')).toBe(false);
    for (const k of JOB_KINDS) expect(JOB_STEPS[k].at(-1)).toBe('done');
  });
});

describe('telemetry validation', () => {
  const snap: CloudSnapshot = {
    cloud_id: 'cld_x',
    ts_ms: 1,
    kit: 'wave9-e641b51',
    nodes: [{ name: 'edge-us-east-1', role: 'edge', region: 'us-east', site: 'newark', plan: 'g6-dedicated-2', ipv4: '192.0.2.1', state: 'ready', listeners: { udp: 0, wt: 3, hls: 1 } }],
    regions: [{ region: 'us-east', site: 'newark', edges: 2, edges_ready: 2, forwarders: 2, listeners: 4, tx_bps: 1e6, p99_ms: 40 }],
    streams: [{ mesh_stream_id: '1', live: true, listeners: 4 }],
    links: [{ from: 'contrib', to: 'fwd-1', state: 'up', rtt_ms: 1.2 }],
    alerts: [{ severity: 'info', code: 'x', message: 'y' }],
  };

  it('accepts a valid snapshot and reports problems precisely', () => {
    expect(cloudSnapshotProblems(snap)).toEqual([]);
    const bad = { ...snap, nodes: [{ ...snap.nodes[0], role: 'router', listeners: { udp: 0 } }] };
    expect(cloudSnapshotProblems(bad)).toEqual(['nodes[0].role must be one of contributor|distributor|edge|backbone|listener', 'nodes[0].listeners must be {udp, wt, hls}']);
    expect(cloudSnapshotProblems({ cloud_id: 'x' })).toContain('snapshot.nodes must be an array');
  });

  it('validates listener stats', () => {
    const s: ListenerStats = { session_id: 'ses_x', ts_ms: 1, lane: 'webtransport', edge: 'e', region: 'us-east', underruns: 0, lost_parts: 0, received_parts: 10, bytes: 100, playing: true, latency_ms: 12 };
    expect(listenerStatsProblems(s)).toEqual([]);
    expect(listenerStatsProblems({ ...s, lane: 'webrtc' })).toEqual(['stats.lane must be one of webtransport|hls']);
  });

  it('percentiles and loss', () => {
    expect(percentile([], 50)).toBeUndefined();
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 99)).toBe(10);
    expect(lossPpm(1, 999)).toBe(1000);
    expect(lossPpm(0, 0)).toBe(0);
  });
});

describe('webhook events and pricing', () => {
  it('lists the plan’s events', () => {
    expect(WEBHOOK_EVENTS).toEqual([
      'stream_started', 'stream_ended', 'listener_joined', 'listener_left', 'cloud_deployed', 'cloud_down',
      'scale_up', 'scale_down', 'upgrade_started', 'upgrade_finished', 'node_unhealthy', 'alert',
    ]);
  });

  it('marks rates as placeholders and estimates in comparable units', () => {
    expect(PRICING_IS_PLACEHOLDER).toBe(true);
    expect(PLACEHOLDER_RATES.final).toBe(false);
    const c = estimateCost({ listener_minutes: 10_000, publish_minutes: 60, gb_out: 10 });
    expect(c.placeholder).toBe(true);
    expect(c.total_usd).toBeCloseTo(c.listener_usd + c.publish_usd + c.gb_out_usd, 2);
    expect(bytesToGb(2.5e9)).toBe(2.5);
  });

  it('slugify', () => {
    expect(slugify('Radio Zürich — Live!')).toBe('radio-zurich-live');
    expect(slugify('***')).toBe('');
  });
});
