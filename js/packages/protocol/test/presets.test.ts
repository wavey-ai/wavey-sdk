import { describe, expect, it } from 'vitest';
import {
  CLOUD_PRESETS,
  CLOUD_PRESET_IDS,
  DEFAULT_CAPS,
  estimateHourlyUsd,
  isCloudPresetId,
  nodeCount,
  presetTopology,
  topologyProblems,
} from '../src/index';

describe('cloud presets', () => {
  it('state the prices and node counts the price function gives', () => {
    for (const id of CLOUD_PRESET_IDS) {
      const p = CLOUD_PRESETS[id];
      const t = presetTopology(id);
      const usd = estimateHourlyUsd(t);
      const n = nodeCount(t);
      expect({ id, min: usd.min, max: usd.max, nodes_min: n.min, nodes_max: n.max }).toEqual({
        id,
        min: p.hourly_usd_min,
        max: p.hourly_usd_max,
        nodes_min: p.nodes_min,
        nodes_max: p.nodes_max,
      });
    }
    // The numbers the CLI and the dashboard show.
    expect([CLOUD_PRESETS.starter.nodes_min, CLOUD_PRESETS.starter.hourly_usd_min]).toEqual([5, 0.324]);
    expect([CLOUD_PRESETS.transatlantic.nodes_min, CLOUD_PRESETS.transatlantic.hourly_usd_min]).toEqual([19, 1.08]);
    expect([CLOUD_PRESETS.global.nodes_min, CLOUD_PRESETS.global.hourly_usd_min]).toEqual([17, 0.972]);
  });

  it('fit the caps (starter and global fit the $1/h preview cap; transatlantic fits $1.25/h)', () => {
    expect(topologyProblems(presetTopology('starter'), DEFAULT_CAPS)).toEqual([]);
    expect(topologyProblems(presetTopology('global'), DEFAULT_CAPS)).toEqual([]);
    expect(topologyProblems(presetTopology('transatlantic'))).toEqual([]);
    expect(topologyProblems(presetTopology('transatlantic'), { max_nodes: 40, max_hourly_usd: 1.25 })).toEqual([]);
  });

  it('take other regions; the contributor follows when its region is left out', () => {
    const tokyo = presetTopology('starter', ['ap-northeast']);
    expect(tokyo.contributor.region).toBe('ap-northeast');
    expect(tokyo.regions.map((r) => r.region)).toEqual(['ap-northeast']);
    const two = presetTopology('global', ['gb-lon', 'us-east']);
    expect(two.contributor.region).toBe('us-east');
    const ta = presetTopology('transatlantic');
    expect(ta.regions.map((r) => r.region)).toEqual(['us-east', 'us-lax', 'us-ord', 'us-mia', 'gb-lon', 'nl-ams']);
    expect(ta.contributor.region).toBe('us-east');
    expect(() => presetTopology('starter', ['us-east', 'gb-lon'])).toThrow('one region');
    expect(() => presetTopology('global', ['moon-1'])).toThrow('unknown region');
    expect(isCloudPresetId('transatlantic')).toBe(true);
    expect(isCloudPresetId('global')).toBe(true);
    expect(isCloudPresetId('huge')).toBe(false);
  });
});
