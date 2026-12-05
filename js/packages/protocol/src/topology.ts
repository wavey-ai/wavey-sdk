// A cloud's shape: one contributor (optionally a standby), then per region
// forwarders and edges. Provisioned capacity is the floor (`edges_min`,
// `forwarders`); autoscaling moves edges between `edges_min` and `edges_max`.

import { isObject } from './jwt';
import { CONTRIBUTOR_PLAN, MIN_PLAN, isDedicatedPlan, isRegionId, planInfo, regionInfo, type DedicatedPlanId } from './regions';

export interface ContributorSpec {
  region: string;
  plan: DedicatedPlanId;
  /** A second contributor in another region for hitless failover. */
  standby: boolean;
  standby_region?: string;
}

export interface RegionCapacity {
  region: string;
  /** Site slug; defaults to the region's (e.g. "newark"). */
  site?: string;
  /** Provisioned floor: the autoscaler never goes below this. */
  edges_min: number;
  edges_max: number;
  /** Forwarders (distributors) in the region; fixed, not autoscaled. */
  forwarders: number;
  edge_plan: DedicatedPlanId;
  forwarder_plan: DedicatedPlanId;
  /** True when the region's servers are powered down ($0/h) to save cost while keeping the PoP in the topology. */
  paused?: boolean;
}

export interface CloudTopology {
  contributor: ContributorSpec;
  regions: RegionCapacity[];
}

export interface AutoscalePolicy {
  region: string;
  enabled: boolean;
  /** Scale up when listeners per ready edge exceed this. */
  scale_up_listeners_per_edge: number;
  /** Scale up when the busiest edge's CPU (0..1) exceeds this. */
  scale_up_cpu: number;
  /** Scale down when listeners per edge fall below this (and CPU below scale_down_cpu). */
  scale_down_listeners_per_edge: number;
  scale_down_cpu: number;
  /** Minimum seconds between two actions in the region. */
  cooldown_s: number;
  /** ISO 8601; set by the API. */
  updated_at?: string;
}

export const DEFAULT_AUTOSCALE: Omit<AutoscalePolicy, 'region' | 'updated_at'> = {
  enabled: false,
  scale_up_listeners_per_edge: 400,
  scale_up_cpu: 0.6,
  scale_down_listeners_per_edge: 100,
  scale_down_cpu: 0.25,
  cooldown_s: 300,
};

/** Agent guards, mirroring the lab tool's defaults (NEEDLETAIL_LINODE_MAX_*). */
export const DEFAULT_CAPS = {
  max_nodes: 40,
  max_hourly_usd: 1.0,
} as const;

/** Longest lab watchdog a deploy may ask for: the mesh kit refuses `add` beyond 6 h of a lab's life. */
export const MAX_WATCHDOG_HOURS = 6;

/**
 * The agent's clock slack on its own watchdog limit, s (the agent's
 * WATCHDOG_SKEW_S): it applies an extension up to its max_watchdog_hours
 * (Agent.max_watchdog_hours, Cloud.agent_max_watchdog_hours) from now plus
 * this, and refuses a later one with reason 'beyond_agent_limit'.
 */
export const AGENT_WATCHDOG_SKEW_S = 300;

/**
 * Whether the agent would refuse keeping a cloud `hours` from now as beyond
 * its own limit of `maxHours` (its max_watchdog_hours): more than
 * `maxHours` h plus AGENT_WATCHDOG_SKEW_S. False when the limit is unknown
 * (null or undefined). The lab's own limit (MAX_WATCHDOG_HOURS from the
 * run's start, Cloud.watchdog_deadline_max) is apart. Compared in whole
 * seconds, as the agent does: (2 + 300/3600) h is 7500 s, not 7500.000000000001.
 */
export function beyondAgentWatchdogLimit(hours: number, maxHours: number | null | undefined): boolean {
  if (typeof maxHours !== 'number' || !(maxHours > 0)) return false;
  return beyondAgentWatchdogLimitS(Math.round(hours * 3600), maxHours);
}

/**
 * Whether `watchdogHours` represents an indefinite production hosted deploy
 * (only permitted for `kind === 'hosted'` clouds; BYO / lab clouds always run
 * under the bounded <= MAX_WATCHDOG_HOURS watchdog).
 */
export function isIndefiniteWatchdog(watchdogHours: number | null | undefined, cloudKind?: 'hosted' | 'byo'): boolean {
  return cloudKind === 'hosted' && (watchdogHours === null || watchdogHours === 0);
}

/**
 * Whether the agent would refuse a DEPLOY with `watchdogHours`
 * (CloudDeployRequest.watchdog_hours) as beyond its own limit of `maxHours`
 * (its max_watchdog_hours; Agent.max_watchdog_hours,
 * Cloud.agent_max_watchdog_hours): more than `maxHours`, with NO clock
 * slack (unlike an extension, beyondAgentWatchdogLimit): a deploy exactly at
 * the limit passes. The API refuses such a deploy itself since wave 6 (400
 * invalid_body, AgentWatchdogLimitDetails). False when the limit is unknown,
 * or for an indefinite hosted deploy (`kind === 'hosted'` with `null`/`0`).
 */
export function beyondAgentDeployLimit(
  watchdogHours: number | null | undefined,
  maxHours: number | null | undefined,
  cloudKind?: 'hosted' | 'byo',
): boolean {
  if (isIndefiniteWatchdog(watchdogHours, cloudKind)) return false;
  return typeof watchdogHours === 'number' && typeof maxHours === 'number' && maxHours > 0 && watchdogHours > maxHours;
}

/** As beyondAgentWatchdogLimit, for a keep of `seconds` from now (whole seconds). */
export function beyondAgentWatchdogLimitS(seconds: number, maxHours: number | null | undefined): boolean {
  return typeof maxHours === 'number' && maxHours > 0 && Math.round(seconds) > Math.round(maxHours * 3600) + AGENT_WATCHDOG_SKEW_S;
}

export interface CloudCaps {
  max_nodes: number;
  max_hourly_usd: number;
}

export function defaultRegionCapacity(region: string): RegionCapacity {
  return { region, edges_min: 2, edges_max: 4, forwarders: 2, edge_plan: MIN_PLAN, forwarder_plan: MIN_PLAN };
}

/** Node counts at the floor and at the ceiling. */
export function nodeCount(t: CloudTopology): { min: number; max: number } {
  const contributors = t.contributor.standby ? 2 : 1;
  let min = contributors;
  let max = contributors;
  for (const r of t.regions) {
    if (r.paused) continue;
    min += r.forwarders + r.edges_min;
    max += r.forwarders + r.edges_max;
  }
  return { min, max };
}

function hourly(plan: string): number {
  return planInfo(plan)?.hourly_usd ?? Number.NaN;
}

/**
 * Hourly Linode list price of a topology at its floor, its ceiling, and
 * (when `edges` gives current edge counts per region) now. Instance prices
 * only: transfer overage is extra.
 */
export function estimateHourlyUsd(
  t: CloudTopology,
  edges?: Readonly<Record<string, number>>,
): { min: number; max: number; current?: number } {
  const c = hourly(t.contributor.plan) * (t.contributor.standby ? 2 : 1);
  let min = c;
  let max = c;
  let current = c;
  for (const r of t.regions) {
    if (r.paused) continue;
    const f = r.forwarders * hourly(r.forwarder_plan);
    const e = hourly(r.edge_plan);
    min += f + r.edges_min * e;
    max += f + r.edges_max * e;
    current += f + (edges?.[r.region] ?? r.edges_min) * e;
  }
  const round = (x: number) => Math.round(x * 1000) / 1000;
  return { min: round(min), max: round(max), ...(edges ? { current: round(current) } : {}) };
}

function int(v: unknown, lo: number, hi: number): boolean {
  return typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
}

/**
 * Checks a topology against Wavey's rules: known regions, dedicated plans
 * only, contributor on g6-dedicated-4 or larger, sane counts, and (when
 * given) node and price caps at the ceiling. Empty when valid.
 */
export function topologyProblems(value: unknown, caps?: CloudCaps): string[] {
  const out: string[] = [];
  if (!isObject(value)) return ['topology must be an object'];
  const c = value['contributor'];
  if (!isObject(c)) out.push('contributor is required');
  else {
    if (!isRegionId(c['region'])) out.push(`contributor.region ${String(c['region'])} is not a supported region`);
    if (!isDedicatedPlan(c['plan'])) out.push('contributor.plan must be a dedicated plan');
    else if ((planInfo(c['plan'])?.vcpus ?? 0) < (planInfo(CONTRIBUTOR_PLAN)?.vcpus ?? 4)) {
      out.push(`contributor.plan must be ${CONTRIBUTOR_PLAN} or larger`);
    }
    if (typeof c['standby'] !== 'boolean') out.push('contributor.standby must be boolean');
    if (c['standby'] === true && c['standby_region'] !== undefined && !isRegionId(c['standby_region'])) {
      out.push('contributor.standby_region is not a supported region');
    }
  }
  const regions = value['regions'];
  if (!Array.isArray(regions) || regions.length === 0) {
    out.push('regions must list at least one region');
    return out;
  }
  const seen = new Set<string>();
  regions.forEach((r: unknown, i) => {
    const p = `regions[${i}]`;
    if (!isObject(r)) return void out.push(`${p} must be an object`);
    const id = r['region'];
    if (!isRegionId(id)) out.push(`${p}.region ${String(id)} is not a supported region`);
    else if (seen.has(id)) out.push(`${p}.region ${id} is listed twice`);
    else seen.add(id);
    if (!int(r['edges_min'], 1, 100)) out.push(`${p}.edges_min must be an integer 1..100`);
    if (!int(r['edges_max'], 1, 100)) out.push(`${p}.edges_max must be an integer 1..100`);
    if (int(r['edges_min'], 1, 100) && int(r['edges_max'], 1, 100) && (r['edges_max'] as number) < (r['edges_min'] as number)) {
      out.push(`${p}.edges_max must be >= edges_min`);
    }
    if (!int(r['forwarders'], 0, 20)) out.push(`${p}.forwarders must be an integer 0..20`);
    if (!isDedicatedPlan(r['edge_plan'])) out.push(`${p}.edge_plan must be a dedicated plan`);
    if (!isDedicatedPlan(r['forwarder_plan'])) out.push(`${p}.forwarder_plan must be a dedicated plan`);
  });
  if (out.length === 0 && caps) {
    const t = value as unknown as CloudTopology;
    const n = nodeCount(t).max;
    if (n > caps.max_nodes) out.push(`ceiling of ${n} nodes exceeds the cap of ${caps.max_nodes}`);
    const usd = estimateHourlyUsd(t).max;
    if (usd > caps.max_hourly_usd) out.push(`ceiling of $${usd}/h exceeds the cap of $${caps.max_hourly_usd}/h`);
  }
  return out;
}

/**
 * A kit's own topology limits (KitRef.topology_rules), reported by the agent.
 * Every field is optional: a rule left out is not checked.
 */
export interface KitTopologyRules {
  /** e.g. 2 for the wave 9 kit: each edge binds its site's first two forwarders. */
  min_forwarders_per_region?: number;
  max_forwarders_per_region?: number;
  min_edges_per_region?: number;
  /** Highest edges_max per region. */
  max_edges_per_region?: number;
  /** Region ids the kit has a site for; a region not listed is refused. */
  regions?: string[];
  /** The contributor's region must also be one of the topology's regions. */
  contributor_region_listed?: boolean;
  /** False: the kit runs one contributor, so a standby is refused. */
  standby_contributor?: boolean;
  /**
   * The most relay children the kit's port plan holds (40 for the wave 9
   * kit, KIT_MAX_RELAY_CHILDREN). Counted by kitRelayChildren: every
   * forwarder of every region, less the contributor's region's first
   * `contributor_first_forwarders` (fed by the contributor itself).
   */
  max_relay_children?: number;
  /**
   * How many forwarders of the contributor's region are not relay children;
   * default min_forwarders_per_region, else 2 (the wave 9 kit's site's first
   * two forwarders).
   */
  contributor_first_forwarders?: number;
}

/**
 * The relay children a topology needs under the kit's counting rule (the
 * agent's kitTopologyProblems): each region's forwarders, except that the
 * contributor's region counts only those beyond its first `firstForwarders`.
 */
export function kitRelayChildren(t: CloudTopology, firstForwarders = 2): number {
  let n = 0;
  for (const r of t.regions) n += r.region === t.contributor.region ? Math.max(0, r.forwarders - firstForwarders) : r.forwarders;
  return n;
}

/** Problems with a topology under a kit's rules (empty when it fits or there are no rules). */
export function kitRulesProblems(t: CloudTopology, rules: KitTopologyRules | undefined | null, kitId = 'the kit'): string[] {
  if (!isObject(rules)) return [];
  const out: string[] = [];
  const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const minF = n(rules.min_forwarders_per_region);
  const maxF = n(rules.max_forwarders_per_region);
  const minE = n(rules.min_edges_per_region);
  const maxE = n(rules.max_edges_per_region);
  const known = Array.isArray(rules.regions) ? new Set(rules.regions.filter((r) => typeof r === 'string')) : null;
  if (rules.standby_contributor === false && t.contributor.standby) out.push(`${kitId} runs one contributor: no standby`);
  if (rules.contributor_region_listed === true && !t.regions.some((r) => r.region === t.contributor.region)) {
    out.push(`${kitId} needs the contributor's region ${t.contributor.region} among the regions`);
  }
  for (const r of t.regions) {
    if (known && !known.has(r.region)) out.push(`${kitId} has no site in ${r.region} (it has ${[...known].join(', ') || 'none'})`);
    if (minF !== null && r.forwarders < minF) out.push(`${r.region}: ${kitId} needs at least ${minF} forwarders per region`);
    if (maxF !== null && r.forwarders > maxF) out.push(`${r.region}: ${kitId} allows at most ${maxF} forwarders per region`);
    if (minE !== null && r.edges_min < minE) out.push(`${r.region}: ${kitId} needs at least ${minE} edges per region`);
    if (maxE !== null && r.edges_max > maxE) out.push(`${r.region}: ${kitId} allows at most ${maxE} edges per region`);
  }
  const maxRelay = n(rules.max_relay_children);
  if (maxRelay !== null) {
    const first = n(rules.contributor_first_forwarders) ?? minF ?? 2;
    const relay = kitRelayChildren(t, first);
    if (relay > maxRelay) out.push(`${relay} relay children (forwarders beyond the contributor's first ${first}); ${kitId}'s port plan holds ${maxRelay}`);
  }
  return out;
}

// ---- presets: the same shapes and prices in the dashboard wizard and the CLI ----

export const CLOUD_PRESET_IDS = ['starter', 'transatlantic', 'global'] as const;
export type CloudPresetId = (typeof CLOUD_PRESET_IDS)[number];

export interface CloudPreset {
  id: CloudPresetId;
  label: string;
  summary: string;
  /** Default regions; `starter` takes exactly one (presetTopology's `regions`). */
  regions: readonly string[];
  contributor_region: string;
  /** Per region. */
  edges_min: number;
  edges_max: number;
  forwarders: number;
  /** Of the default regions, at Linode list prices (dedicated CPU): estimateHourlyUsd and nodeCount of presetTopology(id). */
  nodes_min: number;
  nodes_max: number;
  hourly_usd_min: number;
  hourly_usd_max: number;
}

/**
 * Starter: one region (default us-east), a contributor, 2 forwarders and 2
 * edges (autoscaling up to 4): 5 nodes, $0.324/h (7 nodes, $0.432/h at the
 * ceiling). Transatlantic: US East, West, North, South, London and Amsterdam
 * with 2 forwarders and 1 edge each, the contributor in Newark: 19 nodes,
 * $1.08/h (needs a cap of at least $1.08/h or staff hosted deploy). Global:
 * London, Newark, Tokyo and Sydney with 2 forwarders and 2 edges each, the
 * contributor in Newark: 17 nodes, $0.972/h. Global's ceiling is its floor:
 * the preview's price cap is $1.00/h per cloud, so a third edge anywhere
 * needs a higher cap (QuotaResponse.cloud_caps) or a forwarder fewer.
 */
export const CLOUD_PRESETS: Readonly<Record<CloudPresetId, CloudPreset>> = {
  starter: {
    id: 'starter',
    label: 'Starter',
    summary: 'One region: a contributor, 2 forwarders and 2 edges (autoscaling up to 4)',
    regions: ['us-east'],
    contributor_region: 'us-east',
    edges_min: 2,
    edges_max: 4,
    forwarders: 2,
    nodes_min: 5,
    nodes_max: 7,
    hourly_usd_min: 0.324,
    hourly_usd_max: 0.432,
  },
  transatlantic: {
    id: 'transatlantic',
    label: 'Transatlantic',
    summary: 'Newark, Los Angeles, Chicago, Miami, London and Amsterdam: 2 forwarders and 1 edge each, the contributor in Newark',
    regions: ['us-east', 'us-lax', 'us-ord', 'us-mia', 'gb-lon', 'nl-ams'],
    contributor_region: 'us-east',
    edges_min: 1,
    edges_max: 1,
    forwarders: 2,
    nodes_min: 19,
    nodes_max: 19,
    hourly_usd_min: 1.08,
    hourly_usd_max: 1.08,
  },
  global: {
    id: 'global',
    label: 'Global',
    summary: 'London, Newark, Tokyo and Sydney: 2 forwarders and 2 edges each, the contributor in Newark',
    regions: ['gb-lon', 'us-east', 'ap-northeast', 'ap-southeast'],
    contributor_region: 'us-east',
    edges_min: 2,
    edges_max: 2,
    forwarders: 2,
    nodes_min: 17,
    nodes_max: 17,
    hourly_usd_min: 0.972,
    hourly_usd_max: 0.972,
  },
};

export function isCloudPresetId(v: unknown): v is CloudPresetId {
  return typeof v === 'string' && (CLOUD_PRESET_IDS as readonly string[]).includes(v);
}

/**
 * The topology of a preset. `regions` replaces the preset's regions (the
 * starter's one region, say); the contributor moves to the first of them
 * when the preset's contributor region is not among them. Throws an Error
 * naming every problem (an unknown region, a starter with several).
 */
export function presetTopology(id: CloudPresetId, regions?: readonly string[]): CloudTopology {
  const p = CLOUD_PRESETS[id];
  if (!p) throw new Error(`unknown preset "${String(id)}" (${CLOUD_PRESET_IDS.join(', ')})`);
  const list = regions && regions.length ? [...regions] : [...p.regions];
  if (id === 'starter' && list.length !== 1) throw new Error('the starter preset has one region');
  for (const r of list) if (!isRegionId(r)) throw new Error(`unknown region "${r}"`);
  const contributor = list.includes(p.contributor_region) ? p.contributor_region : (list[0] as string);
  const t: CloudTopology = {
    contributor: { region: contributor, plan: CONTRIBUTOR_PLAN, standby: false },
    regions: list.map((region) => ({ region, edges_min: p.edges_min, edges_max: p.edges_max, forwarders: p.forwarders, edge_plan: MIN_PLAN, forwarder_plan: MIN_PLAN })),
  };
  const problems = topologyProblems(t);
  if (problems.length) throw new Error(problems.join('; '));
  return t;
}

/** Site slug for a capacity entry (explicit, else the region's). */
export function siteOf(r: Pick<RegionCapacity, 'region' | 'site'>): string {
  return r.site ?? regionInfo(r.region)?.site ?? r.region;
}

export function autoscalePolicyProblems(value: unknown): string[] {
  const out: string[] = [];
  if (!isObject(value)) return ['policy must be an object'];
  if (!isRegionId(value['region'])) out.push('region is not a supported region');
  if (typeof value['enabled'] !== 'boolean') out.push('enabled must be boolean');
  for (const k of ['scale_up_listeners_per_edge', 'scale_down_listeners_per_edge'] as const) {
    if (!int(value[k], 0, 1_000_000)) out.push(`${k} must be a non-negative integer`);
  }
  for (const k of ['scale_up_cpu', 'scale_down_cpu'] as const) {
    const v = value[k];
    if (typeof v !== 'number' || !(v >= 0 && v <= 1)) out.push(`${k} must be a fraction 0..1`);
  }
  if (!int(value['cooldown_s'], 30, 86_400)) out.push('cooldown_s must be an integer 30..86400');
  if (out.length === 0) {
    if ((value['scale_down_listeners_per_edge'] as number) >= (value['scale_up_listeners_per_edge'] as number)) {
      out.push('scale_down_listeners_per_edge must be below scale_up_listeners_per_edge');
    }
    if ((value['scale_down_cpu'] as number) >= (value['scale_up_cpu'] as number)) {
      out.push('scale_down_cpu must be below scale_up_cpu');
    }
  }
  return out;
}
