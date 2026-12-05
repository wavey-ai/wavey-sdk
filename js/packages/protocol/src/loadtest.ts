// Test listeners ("load test"): a job kind 'loadtest' that the cloud's agent
// runs by creating listener hosts INSIDE the cloud's lab, one or more per
// region (dedicated plans only), installing the mesh kit's headless readers
// on them, reading the stream from that region's edges for `duration_s`, and
// deleting the hosts again. Each listener's stats go raw into the run
// archive; per-region summaries come back as the job's result.
//
// Why inside the lab: listeners on the operator host measure the ocean
// between it and a far region, not the region (the four-region demo of
// 24 Nov 2026). A listener host in London reads London's edges.
//
// Readers (the kit's own, in av-mesh):
//   hls  needletail-reader       LL-HLS, one request per part, as a player does
//   udp  needletail-udp-client   RaptorQ FEC UDP to the client, assigned by the edge
// Part age is the time from the contributor publishing a part to its
// arrival at the listener (both hosts on Linode's NTP), per listener.

import { isDedicatedPlan, planInfo } from './regions';
import { percentile } from './telemetry';
import type { Codec } from './api/streams';
import type { WarmMemoryResult } from './jobs';

export const LOADTEST_LANES = ['hls', 'udp'] as const;
export type LoadtestLane = (typeof LOADTEST_LANES)[number];

/** The plans a listener host runs on (dedicated CPU only). */
export const LOADTEST_SMALL_PLAN = 'g6-dedicated-2';
export const LOADTEST_PLAN = 'g6-dedicated-4';

/**
 * Listeners one host carries. Starting values: an HLS reader asks for every
 * 1 ms part (about 1,000 requests a second each); a UDP client receives
 * datagrams. The agent records each host's CPU and marks a region whose
 * host passed LOADTEST_HOST_BUSY_PCT as limited by the load host, so a
 * number that measured the load host is never shown as the edge's.
 */
export const LOADTEST_HOST_CAPACITY: Readonly<Record<LoadtestLane, { small: number; large: number }>> = {
  hls: { small: 10, large: 50 },
  udp: { small: 40, large: 200 },
};

export const LOADTEST_LIMITS = {
  minDurationS: 10,
  maxDurationS: 1800,
  defaultDurationS: 120,
  maxRegions: 8,
  maxHostsPerRegion: 4,
  /** Time the agent allows for creating, installing and collecting, on top of the run. */
  overheadS: 20 * 60,
  /** The lab's watchdog must be at least this far past the run's end. */
  watchdogMarginS: 15 * 60,
} as const;

/** Host CPU above which a region's numbers are marked as limited by the load host. */
export const LOADTEST_HOST_BUSY_PCT = 80;

export interface LoadtestRegionSpec {
  region: string;
  listeners: number;
  lane: LoadtestLane;
}

/** The stream under test, resolved by the API. */
export interface LoadtestStreamRef {
  stream_id: string;
  name: string;
  /** The mesh stream id the edges serve it as (e.g. "3001"). */
  mesh_stream_id: string;
  codec: Codec;
  frame_us: number;
}

export interface LoadtestParams {
  regions: LoadtestRegionSpec[];
  duration_s: number;
  stream: LoadtestStreamRef;
}

/** POST .../clouds/{cloud}/loadtest -> CloudJobResponse */
export interface CloudLoadtestRequest {
  regions: LoadtestRegionSpec[];
  /** Default 120. */
  duration_s?: number;
  /** Stream name or id; default the cloud's only (or only live) stream. */
  stream?: string;
}

export interface LoadtestHostPlan {
  region: string;
  lane: LoadtestLane;
  listeners: number;
  plan: string;
  hosts: number;
  /** Listeners on the busiest host. */
  per_host: number;
}

/** Most listeners one region spec may ask for (the hosts at their large capacity). */
export function loadtestMaxListeners(lane: LoadtestLane): number {
  return LOADTEST_HOST_CAPACITY[lane].large * LOADTEST_LIMITS.maxHostsPerRegion;
}

/** Hosts for one region spec: one small host for a small crowd, else large hosts. */
export function loadtestHostPlan(spec: LoadtestRegionSpec): LoadtestHostPlan {
  const cap = LOADTEST_HOST_CAPACITY[spec.lane];
  const n = Math.max(1, Math.floor(spec.listeners));
  if (n <= cap.small) return { region: spec.region, lane: spec.lane, listeners: n, plan: LOADTEST_SMALL_PLAN, hosts: 1, per_host: n };
  const hosts = Math.ceil(n / cap.large);
  return { region: spec.region, lane: spec.lane, listeners: n, plan: LOADTEST_PLAN, hosts, per_host: Math.ceil(n / hosts) };
}

export function loadtestPlan(specs: readonly LoadtestRegionSpec[]): LoadtestHostPlan[] {
  return specs.map(loadtestHostPlan);
}

export interface LoadtestPrice {
  hosts: number;
  /** The listener hosts' list price per hour. */
  hourly_usd: number;
  /** Linode bills each host a whole hour at least: the run's cost at list price. */
  cost_usd: number;
  /** Hours each host is billed (whole hours). */
  billed_hours: number;
}

/** What the listener hosts cost: list price per hour, and whole hours over the run plus overhead. */
export function loadtestPrice(specs: readonly LoadtestRegionSpec[], durationS: number): LoadtestPrice {
  let hosts = 0;
  let hourly = 0;
  for (const p of loadtestPlan(specs)) {
    hosts += p.hosts;
    hourly += p.hosts * (planInfo(p.plan)?.hourly_usd ?? Number.NaN);
  }
  const billedHours = Math.max(1, Math.ceil((Math.max(0, durationS) + LOADTEST_LIMITS.overheadS) / 3600));
  return { hosts, hourly_usd: round4(hourly), cost_usd: round4(hourly * billedHours), billed_hours: billedHours };
}

/** Problems with a load test request against the cloud's regions (empty when it may run). */
export function loadtestProblems(req: { regions?: unknown; duration_s?: unknown }, cloudRegions: readonly string[]): string[] {
  const out: string[] = [];
  const d = req.duration_s;
  if (d !== undefined && (typeof d !== 'number' || !Number.isInteger(d) || d < LOADTEST_LIMITS.minDurationS || d > LOADTEST_LIMITS.maxDurationS)) {
    out.push(`duration_s must be a whole number of seconds, ${LOADTEST_LIMITS.minDurationS}..${LOADTEST_LIMITS.maxDurationS}`);
  }
  if (!Array.isArray(req.regions) || req.regions.length === 0) {
    out.push('regions must be a non-empty array of {region, listeners, lane}');
    return out;
  }
  if (req.regions.length > LOADTEST_LIMITS.maxRegions) out.push(`at most ${LOADTEST_LIMITS.maxRegions} region entries`);
  const seen = new Set<string>();
  req.regions.forEach((r: unknown, i) => {
    if (typeof r !== 'object' || r === null) return void out.push(`regions[${i}] must be an object`);
    const o = r as Record<string, unknown>;
    const region = o['region'];
    const lane = o['lane'] ?? 'hls';
    const n = o['listeners'];
    if (typeof region !== 'string' || !cloudRegions.includes(region)) out.push(`regions[${i}].region ${String(region)} is not a region of this cloud (${cloudRegions.join(', ')})`);
    if (typeof lane !== 'string' || !(LOADTEST_LANES as readonly string[]).includes(lane)) out.push(`regions[${i}].lane must be one of ${LOADTEST_LANES.join('|')}`);
    else if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > loadtestMaxListeners(lane as LoadtestLane)) {
      out.push(`regions[${i}].listeners must be a whole number, 1..${loadtestMaxListeners(lane as LoadtestLane)} for ${lane}`);
    }
    const key = `${String(region)}/${String(lane)}`;
    if (seen.has(key)) out.push(`regions[${i}]: ${String(region)} with lane ${String(lane)} is listed twice`);
    seen.add(key);
  });
  const valid = (req.regions as unknown[]).filter(
    (r): r is LoadtestRegionSpec =>
      typeof r === 'object' && r !== null && typeof (r as LoadtestRegionSpec).listeners === 'number' && (LOADTEST_LANES as readonly unknown[]).includes((r as LoadtestRegionSpec).lane ?? 'hls'),
  );
  for (const p of loadtestPlan(valid.map((r) => ({ ...r, lane: r.lane ?? 'hls' })))) {
    if (!isDedicatedPlan(p.plan)) out.push(`${p.region}: ${p.plan} is not a dedicated plan`);
  }
  return out;
}

// ---- per listener and per region ----

export interface LoadtestPartAge {
  p50: number | null;
  /** null when the reader does not report it (needletail-reader reports p50, p99 and max). */
  p95: number | null;
  p99: number | null;
  max: number | null;
}

/** One test listener's stats (one line of the raw NDJSON, without its raw report). */
export interface LoadtestListenerStats {
  session: string;
  region: string;
  lane: LoadtestLane;
  host: string;
  /** The edge (cache) that served it last. */
  edge: string | null;
  ok: boolean;
  error?: string;
  parts: number;
  parts_per_s: number | null;
  /** Parts no edge supplied (given up). */
  missing: number;
  /** Parts the edge marked as gaps (UDP gap parts; the HLS reader counts every hole as missing, so 0 there). */
  gaps: number;
  part_age_ms: LoadtestPartAge;
  /** Connect to the first part. */
  first_part_ms: number | null;
  stalls: number | null;
  moves: number;
}

export interface LoadtestRegionSummary {
  region: string;
  lane: LoadtestLane;
  /** Listeners asked for. */
  listeners: number;
  /** Listeners whose report came back, and those that ran without an error. */
  listeners_reporting: number;
  listeners_ok: number;
  hosts: number;
  plan: string;
  parts: number;
  parts_per_s_mean: number | null;
  parts_per_s_min: number | null;
  missing: number;
  gaps: number;
  /** (missing + gaps) over the parts expected, ppm. */
  gap_ppm: number | null;
  /** Medians over the listeners of each listener's percentile. */
  part_age_p50_ms: number | null;
  part_age_p95_ms: number | null;
  part_age_p99_ms: number | null;
  /** The worst listener's p99, and the worst single part. */
  part_age_p99_worst_ms: number | null;
  part_age_max_ms: number | null;
  first_part_p50_ms: number | null;
  first_part_max_ms: number | null;
  stalls: number | null;
  /** Highest CPU of the region's load hosts during the run, percent. */
  host_cpu_max_pct: number | null;
  /** A load host passed LOADTEST_HOST_BUSY_PCT: the numbers may measure the load host. */
  host_limited: boolean;
  /** Listeners per serving edge at the end. */
  edges: Record<string, number>;
}

export type LoadtestPhase = 'validate' | 'hosts' | 'install' | 'running' | 'collect' | 'cleanup' | 'done';

export interface LoadtestRegionLive {
  region: string;
  lane: LoadtestLane;
  listeners: number;
  hosts: number;
  hosts_ready: number;
  readers_running: number | null;
  host_cpu_pct: number | null;
  /** Listeners the region's edges count now (their own gauges). */
  edge_listeners: number | null;
}

/** Live progress of a load test (JobProgress.loadtest). */
export interface LoadtestProgress {
  phase: LoadtestPhase;
  duration_s: number;
  elapsed_s: number;
  regions: LoadtestRegionLive[];
}

export interface LoadtestHostRecord {
  name: string;
  region: string;
  plan: string;
  hourly_usd: number;
  created_unix: number | null;
  deleted: boolean;
}

export interface LoadtestResult {
  stream: LoadtestStreamRef;
  duration_s: number;
  started_at: string;
  finished_at: string;
  regions: LoadtestRegionSummary[];
  hosts: LoadtestHostRecord[];
  /** Every listener host was deleted at the end. */
  hosts_deleted: boolean;
  load_hourly_usd: number;
  /** The listener hosts' cost at list price, whole hours each. */
  cost_usd: number | null;
  /** Where the raw per-listener data is, on the agent's host. */
  archive_dir?: string;
  readers: Record<LoadtestLane, string>;
  notes: string[];
  /** Memory warming of the listener hosts before their readers were installed. */
  warm?: WarmMemoryResult;
}

function round4(x: number): number {
  return Math.round(x * 10000) / 10000;
}

function round1(x: number | undefined | null): number | null {
  return x === undefined || x === null || !Number.isFinite(x) ? null : Math.round(x * 10) / 10;
}

function nums(values: readonly (number | null | undefined)[]): number[] {
  return values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
}

/** One region's summary from its listeners' stats (pure; the agent, API and dashboard share it). */
export function summarizeLoadtestRegion(
  spec: LoadtestRegionSpec,
  listeners: readonly LoadtestListenerStats[],
  hosts: { count: number; plan: string; cpuMaxPct: number | null },
  durationS: number,
): LoadtestRegionSummary {
  const mine = listeners.filter((l) => l.region === spec.region && l.lane === spec.lane);
  const ok = mine.filter((l) => l.ok);
  const parts = mine.reduce((a, l) => a + l.parts, 0);
  const missing = mine.reduce((a, l) => a + l.missing, 0);
  const gaps = mine.reduce((a, l) => a + l.gaps, 0);
  const rates = nums(ok.map((l) => l.parts_per_s));
  const med = (xs: number[]) => round1(percentile(xs, 50));
  const edges: Record<string, number> = {};
  for (const l of mine) if (l.edge) edges[l.edge] = (edges[l.edge] ?? 0) + 1;
  const stalls = nums(mine.map((l) => l.stalls));
  const expected = parts + missing + gaps;
  return {
    region: spec.region,
    lane: spec.lane,
    listeners: spec.listeners,
    listeners_reporting: mine.length,
    listeners_ok: ok.length,
    hosts: hosts.count,
    plan: hosts.plan,
    parts,
    parts_per_s_mean: rates.length ? round1(rates.reduce((a, x) => a + x, 0) / rates.length) : durationS > 0 && mine.length ? round1(parts / mine.length / durationS) : null,
    parts_per_s_min: rates.length ? round1(Math.min(...rates)) : null,
    missing,
    gaps,
    gap_ppm: expected > 0 ? Math.round(((missing + gaps) / expected) * 1_000_000) : null,
    part_age_p50_ms: med(nums(ok.map((l) => l.part_age_ms.p50))),
    part_age_p95_ms: med(nums(ok.map((l) => l.part_age_ms.p95))),
    part_age_p99_ms: med(nums(ok.map((l) => l.part_age_ms.p99))),
    part_age_p99_worst_ms: round1(nums(ok.map((l) => l.part_age_ms.p99)).reduce((a, x) => Math.max(a, x), Number.NEGATIVE_INFINITY)),
    part_age_max_ms: round1(nums(ok.map((l) => l.part_age_ms.max)).reduce((a, x) => Math.max(a, x), Number.NEGATIVE_INFINITY)),
    first_part_p50_ms: med(nums(ok.map((l) => l.first_part_ms))),
    first_part_max_ms: round1(nums(ok.map((l) => l.first_part_ms)).reduce((a, x) => Math.max(a, x), Number.NEGATIVE_INFINITY)),
    stalls: stalls.length ? stalls.reduce((a, x) => a + x, 0) : null,
    host_cpu_max_pct: round1(hosts.cpuMaxPct),
    host_limited: hosts.cpuMaxPct !== null && hosts.cpuMaxPct > LOADTEST_HOST_BUSY_PCT,
    edges,
  };
}
