import { describe, expect, it } from 'vitest';
import {
  DEDICATED_PLANS,
  DEFAULT_AUTOSCALE,
  DEFAULT_CAPS,
  assertDedicatedPlan,
  autoscalePolicyProblems,
  defaultRegionCapacity,
  distanceKm,
  estimateHourlyUsd,
  isDedicatedPlan,
  isRegionId,
  nodeCount,
  regionsByDistance,
  siteOf,
  topologyProblems,
  type CloudTopology,
} from '../src/index';

describe('plan guard', () => {
  it('accepts only dedicated plans', () => {
    for (const p of ['g6-dedicated-2', 'g6-dedicated-4', 'g6-dedicated-8', 'g6-dedicated-16', 'g6-dedicated-32']) {
      expect(isDedicatedPlan(p)).toBe(true);
    }
    for (const p of ['g6-nanode-1', 'g6-standard-2', 'g6-standard-4', 'g6-dedicated-3', 'g7-dedicated-2', 'g6-dedicated-2 ', '', null, 2]) {
      expect(isDedicatedPlan(p)).toBe(false);
    }
    expect(() => assertDedicatedPlan('g6-standard-2')).toThrow(/dedicated CPU plans only/);
    expect(() => assertDedicatedPlan('g6-dedicated-2')).not.toThrow();
  });

  it('has the agreed prices', () => {
    const price = Object.fromEntries(DEDICATED_PLANS.map((p) => [p.id, p.hourly_usd]));
    expect(price['g6-dedicated-2']).toBe(0.054);
    expect(price['g6-dedicated-4']).toBe(0.108);
    expect(price['g6-dedicated-8']).toBe(0.216);
  });
});

describe('regions', () => {
  it('knows the regions in use', () => {
    for (const r of [
      'gb-lon',
      'us-east',
      'ap-northeast',
      'ap-southeast',
      'nl-ams',
      'de-fra-2',
      'fr-par',
      'se-sto',
      'it-mil',
      'es-mad',
      'us-west',
      'us-lax',
      'us-ord',
      'us-mia',
      'us-central',
      'us-sea',
      'ca-central',
      'ap-south',
    ]) {
      expect(isRegionId(r)).toBe(true);
    }
    expect(isRegionId('mars-1')).toBe(false);
  });

  it('computes distances and nearest regions', () => {
    // London to Newark is about 5,570 km.
    expect(distanceKm(51.5072, -0.1276, 40.7357, -74.1724)).toBeGreaterThan(5500);
    expect(distanceKm(51.5072, -0.1276, 40.7357, -74.1724)).toBeLessThan(5650);
    const fromParis = regionsByDistance(48.8566, 2.3522, ['us-east', 'gb-lon', 'ap-northeast']);
    expect(fromParis.map((r) => r.region)).toEqual(['gb-lon', 'us-east', 'ap-northeast']);
    expect(regionsByDistance(0, 0, ['nowhere'])).toEqual([]);
  });
});

describe('topology', () => {
  const demo: CloudTopology = {
    contributor: { region: 'us-east', plan: 'g6-dedicated-4', standby: false },
    regions: [{ region: 'us-east', edges_min: 2, edges_max: 3, forwarders: 2, edge_plan: 'g6-dedicated-2', forwarder_plan: 'g6-dedicated-2' }],
  };

  it('prices the M3 demo at about $0.32/h', () => {
    const p = estimateHourlyUsd(demo);
    expect(p.min).toBeCloseTo(0.108 + 4 * 0.054, 3);
    expect(p.max).toBeCloseTo(0.108 + 5 * 0.054, 3);
    expect(estimateHourlyUsd(demo, { 'us-east': 3 }).current).toBeCloseTo(p.max, 3);
    expect(nodeCount(demo)).toEqual({ min: 5, max: 6 });
    expect(siteOf(demo.regions[0]!)).toBe('newark');
  });

  it('accepts a valid topology and enforces caps', () => {
    expect(topologyProblems(demo, DEFAULT_CAPS)).toEqual([]);
    expect(topologyProblems(demo, { max_nodes: 5, max_hourly_usd: 10 })).toEqual([expect.stringMatching(/6 nodes exceeds/)]);
    expect(topologyProblems(demo, { max_nodes: 40, max_hourly_usd: 0.3 })).toEqual([expect.stringMatching(/exceeds the cap/)]);
  });

  it('refuses shared plans, a small contributor, bad counts and unknown regions', () => {
    const bad = {
      contributor: { region: 'us-east', plan: 'g6-dedicated-2', standby: false },
      regions: [
        { region: 'us-east', edges_min: 3, edges_max: 2, forwarders: 1, edge_plan: 'g6-standard-2', forwarder_plan: 'g6-nanode-1' },
        { region: 'us-east', edges_min: 1, edges_max: 1, forwarders: 0, edge_plan: 'g6-dedicated-2', forwarder_plan: 'g6-dedicated-2' },
        { region: 'mars-1', edges_min: 1, edges_max: 1, forwarders: 0, edge_plan: 'g6-dedicated-2', forwarder_plan: 'g6-dedicated-2' },
      ],
    };
    const problems = topologyProblems(bad);
    expect(problems.join('\n')).toMatch(/contributor.plan must be g6-dedicated-4 or larger/);
    expect(problems.join('\n')).toMatch(/edges_max must be >= edges_min/);
    expect(problems.join('\n')).toMatch(/edge_plan must be a dedicated plan/);
    expect(problems.join('\n')).toMatch(/forwarder_plan must be a dedicated plan/);
    expect(problems.join('\n')).toMatch(/listed twice/);
    expect(problems.join('\n')).toMatch(/mars-1 is not a supported region/);
    expect(topologyProblems({ contributor: demo.contributor, regions: [] })).toEqual(['regions must list at least one region']);
  });

  it('default region capacity is valid', () => {
    expect(topologyProblems({ contributor: demo.contributor, regions: [defaultRegionCapacity('gb-lon')] })).toEqual([]);
  });

  it('checks autoscale policies', () => {
    expect(autoscalePolicyProblems({ region: 'us-east', ...DEFAULT_AUTOSCALE })).toEqual([]);
    const p = autoscalePolicyProblems({ ...DEFAULT_AUTOSCALE, region: 'us-east', scale_down_cpu: 0.9, cooldown_s: 5 });
    expect(p.join('\n')).toMatch(/cooldown_s/);
    const q = autoscalePolicyProblems({ ...DEFAULT_AUTOSCALE, region: 'us-east', scale_down_cpu: 0.9 });
    expect(q).toEqual(['scale_down_cpu must be below scale_up_cpu']);
  });
});
