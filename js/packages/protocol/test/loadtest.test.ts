import { describe, expect, it } from 'vitest';
import { JOB_KINDS, JOB_STEPS, loadtestHostPlan, loadtestMaxListeners, loadtestPrice, loadtestProblems, summarizeLoadtestRegion, type LoadtestListenerStats } from '../src';

const listener = (over: Partial<LoadtestListenerStats>): LoadtestListenerStats => ({
  session: 's',
  region: 'gb-lon',
  lane: 'hls',
  host: 'lon-lt-1',
  edge: 'lon-edge-1',
  ok: true,
  parts: 60_000,
  parts_per_s: 1000,
  missing: 0,
  gaps: 0,
  part_age_ms: { p50: 5, p95: null, p99: 12, max: 40 },
  first_part_ms: 300,
  stalls: 0,
  moves: 0,
  ...over,
});

describe('load test contract', () => {
  it('is a job kind with steps that end in done', () => {
    expect(JOB_KINDS).toContain('loadtest');
    expect(JOB_STEPS.loadtest.at(-1)).toBe('done');
  });

  it('plans dedicated hosts only: one small host for a small crowd, else g6-dedicated-4 hosts', () => {
    expect(loadtestHostPlan({ region: 'gb-lon', listeners: 10, lane: 'hls' })).toMatchObject({ plan: 'g6-dedicated-2', hosts: 1 });
    expect(loadtestHostPlan({ region: 'gb-lon', listeners: 11, lane: 'hls' })).toMatchObject({ plan: 'g6-dedicated-4', hosts: 1, per_host: 11 });
    expect(loadtestHostPlan({ region: 'gb-lon', listeners: 101, lane: 'hls' })).toMatchObject({ plan: 'g6-dedicated-4', hosts: 3, per_host: 34 });
    expect(loadtestHostPlan({ region: 'gb-lon', listeners: 40, lane: 'udp' })).toMatchObject({ plan: 'g6-dedicated-2', hosts: 1 });
    expect(loadtestMaxListeners('hls')).toBe(200);
    const price = loadtestPrice([{ region: 'gb-lon', listeners: 2, lane: 'hls' }, { region: 'ap-southeast', listeners: 120, lane: 'hls' }], 120);
    expect(price).toMatchObject({ hosts: 4, billed_hours: 1 });
    expect(price.hourly_usd).toBeCloseTo(0.054 + 3 * 0.108, 6);
    expect(loadtestPrice([{ region: 'gb-lon', listeners: 2, lane: 'hls' }], 1800).billed_hours).toBe(1);
  });

  it('checks requests against the cloud', () => {
    expect(loadtestProblems({ regions: [{ region: 'gb-lon', listeners: 2, lane: 'hls' }], duration_s: 120 }, ['gb-lon'])).toEqual([]);
    expect(loadtestProblems({ regions: [] }, ['gb-lon'])[0]).toMatch(/non-empty/);
    const p = loadtestProblems({ regions: [{ region: 'us-east', listeners: 0, lane: 'webrtc' }, { region: 'gb-lon', listeners: 1.5 }], duration_s: 9 }, ['gb-lon']).join(' | ');
    expect(p).toMatch(/duration_s/);
    expect(p).toMatch(/us-east is not a region of this cloud/);
    expect(p).toMatch(/lane must be one of hls\|udp/);
    expect(p).toMatch(/listeners must be a whole number/);
    expect(loadtestProblems({ regions: [{ region: 'gb-lon', listeners: 1, lane: 'hls' }, { region: 'gb-lon', listeners: 1, lane: 'hls' }] }, ['gb-lon']).join()).toMatch(/listed twice/);
  });

  it('summarises a region: medians over listeners, the worst p99, failed listeners counted, a busy host flagged', () => {
    const ls = [
      listener({ part_age_ms: { p50: 4, p95: null, p99: 10, max: 30 }, first_part_ms: 280 }),
      listener({ part_age_ms: { p50: 6, p95: null, p99: 14, max: 90 }, first_part_ms: 320, missing: 6 }),
      listener({ ok: false, error: 'no report', parts: 0, parts_per_s: 0, part_age_ms: { p50: null, p95: null, p99: null, max: null }, first_part_ms: null }),
      listener({ region: 'us-east' }),
    ];
    const s = summarizeLoadtestRegion({ region: 'gb-lon', listeners: 3, lane: 'hls' }, ls, { count: 1, plan: 'g6-dedicated-2', cpuMaxPct: 91 }, 60);
    expect(s).toMatchObject({ listeners: 3, listeners_reporting: 3, listeners_ok: 2, part_age_p50_ms: 4, part_age_p95_ms: null, part_age_p99_ms: 10, part_age_p99_worst_ms: 14, part_age_max_ms: 90, first_part_p50_ms: 280, missing: 6, host_limited: true });
    expect(s.gap_ppm).toBe(Math.round((6 / 120_006) * 1_000_000));
    expect(s.edges).toEqual({ 'lon-edge-1': 3 });
  });
});
