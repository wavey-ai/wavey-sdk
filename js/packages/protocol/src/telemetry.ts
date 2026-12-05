// Telemetry: the snapshot the agent posts for each cloud every 5 s, the
// listener SDK's stats beacon, and metric series served to the dashboard.
//
// Units: times in ms since the Unix epoch (`ts_ms`), durations in ms,
// rates in bits per second, cpu as a fraction 0..1 of the node's vCPUs,
// loss in parts per million.

import { isObject } from './jwt';

export const CLOUD_SNAPSHOT_SCHEMA = 'wavey.cloud-snapshot.v1';

export const NODE_ROLES = ['contributor', 'distributor', 'edge', 'backbone', 'listener'] as const;
export type NodeRole = (typeof NODE_ROLES)[number];

export const NODE_STATES = ['starting', 'ready', 'degraded', 'draining', 'stopping', 'down', 'unknown'] as const;
export type NodeState = (typeof NODE_STATES)[number];

/** Listener lanes: WebTransport datagrams, or LL-HLS. (Node counters also count raw `udp`.) */
export const LANES = ['webtransport', 'hls'] as const;
export type Lane = (typeof LANES)[number];

export const ALERT_SEVERITIES = ['info', 'warning', 'critical'] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];

export interface NodeListenerCounts {
  udp: number;
  wt: number;
  hls: number;
}

export interface NodeSnapshot {
  /** Lab node name, e.g. "edge-us-east-1" (Linode label is ntsm-<run id>-<name>). */
  name: string;
  role: NodeRole;
  region: string;
  /** City / site name, e.g. "newark". */
  site: string;
  plan: string;
  ipv4: string;
  state: NodeState;
  /** Build or kit head running on the node. */
  build?: string;
  uptime_s?: number;
  /** 0..1 of the node's vCPUs. */
  cpu?: number;
  rx_bps?: number;
  tx_bps?: number;
  listeners: NodeListenerCounts;
  lat?: number;
  lon?: number;
  /** Public endpoints of the node, reported by the agent (edges: hls/wt; contributors: ingest). */
  endpoints?: NodeEndpoints;
}

/**
 * Where clients reach a node. URL templates may contain `{stream}` (replaced
 * with the URI-encoded mesh stream id) and `{session}` (the listener session
 * id). The API hands these to SDKs as they are; it never guesses a URL.
 */
export interface NodeEndpoints {
  /** LL-HLS playlist URL template, e.g. "https://203.0.113.5:8443/hls/{stream}/index.m3u8". */
  hls?: string;
  /** WebTransport URL template, e.g. "https://203.0.113.5:4443/wt/{stream}". */
  wt?: string;
  /** serverCertificateHashes for the WebTransport endpoint (base64 SHA-256). */
  wt_cert_hashes?: string[];
  /** AEP1 ingest address (contributors). */
  ingest?: { host: string; port: number };
}

export interface RegionSnapshot {
  region: string;
  site: string;
  edges: number;
  edges_ready: number;
  /** Distributors/forwarders in the region. */
  forwarders: number;
  listeners: number;
  tx_bps: number;
  p50_ms?: number;
  p99_ms?: number;
  loss_ppm?: number;
  first_audio_ms?: number;
}

export interface StreamSnapshot {
  /** The mesh's stream id (AEP1 / av-mesh). */
  mesh_stream_id: string;
  /** The Wavey stream name, when the agent knows the mapping. */
  name?: string;
  live: boolean;
  /** Age of the newest media at the contributor, ms. */
  head_age_ms?: number;
  listeners: number;
  /**
   * AEP1 session id of the current publication (decimal u64), when the agent
   * knows it; the API passes it to listeners as lanes.wt.aep1_session_id.
   */
  aep1_session_id?: string;
}

export interface LinkSnapshot {
  from: string;
  to: string;
  rtt_ms?: number;
  state: 'up' | 'degraded' | 'down';
}

export interface Alert {
  severity: AlertSeverity;
  /** Stable machine code, e.g. "edge_not_ready", "agent_spend_cap". */
  code: string;
  message: string;
  node?: string;
}

/** Posted by wavey-agent for each cloud every LIMITS.telemetryIntervalS. */
export interface CloudSnapshot {
  schema?: typeof CLOUD_SNAPSHOT_SCHEMA;
  cloud_id: string;
  ts_ms: number;
  /** Kit id the cloud runs, e.g. "wave9-e641b51". */
  kit: string;
  nodes: NodeSnapshot[];
  regions: RegionSnapshot[];
  streams: StreamSnapshot[];
  links?: LinkSnapshot[];
  alerts: Alert[];
}

/** Beacon from @wavey/listener every LIMITS.listenerStatsIntervalS. */
export interface ListenerStats {
  session_id: string;
  ts_ms: number;
  lane: Lane;
  /** Edge node name. */
  edge: string;
  region: string;
  /** End-to-end latency estimate (publisher clock to playout), ms. */
  latency_ms?: number;
  /** Time from connect() to the first audible sample, ms (first beacon after it is known). */
  first_audio_ms?: number;
  /** Jitter buffer depth, ms. */
  buffer_ms?: number;
  /** Cumulative counters since the session started. */
  underruns: number;
  lost_parts: number;
  received_parts: number;
  bytes: number;
  playing: boolean;
  /**
   * Total silence while playing since play started, ms: each underrun's gap
   * plus its refill. Cumulative per session, like `underruns` (the API keeps
   * deltas; a lower value starts the count again). Optional: SDKs before it
   * do not send it, and the API then treats it as unknown, never as 0.
   */
  stall_ms?: number;
}

// ---- metric series (GET .../metrics) ----

export const METRIC_SERIES = {
  listeners: { unit: 'count', label: 'Listeners' },
  p50: { unit: 'ms', label: 'Latency p50' },
  p99: { unit: 'ms', label: 'Latency p99' },
  loss: { unit: 'ppm', label: 'Loss' },
  first_audio: { unit: 'ms', label: 'First audio (median)' },
  tx_bps: { unit: 'bps', label: 'Egress' },
  gb_out: { unit: 'GB', label: 'GB out' },
  cpu: { unit: 'fraction', label: 'CPU (max node)' },
  edges: { unit: 'count', label: 'Edges' },
  edges_ready: { unit: 'count', label: 'Edges ready' },
} as const;

export type MetricSeriesName = keyof typeof METRIC_SERIES;
export type MetricUnit = (typeof METRIC_SERIES)[MetricSeriesName]['unit'];

export function isMetricSeriesName(value: unknown): value is MetricSeriesName {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(METRIC_SERIES, value);
}

/**
 * Listener stall series (wave 3), kept apart from METRIC_SERIES (and
 * MetricSeries.name) so that code switching over MetricSeriesName stays
 * exhaustive: asked for with the `stall_series` query parameter
 * (comma-separated) and answered in the response's `stall_series`
 * (StallSeries), on cloud metrics (per region, every range), a stream's
 * metrics and hosted/metrics (the project's own listeners). From the
 * listeners' beacons, as deltas of their cumulative counters, summed over
 * each step:
 * - `underruns`: underruns (the player ran out of audio) in the step;
 * - `stall_ms`: ms of silence while playing in the step (gap plus refill),
 *   from beacons that carry ListenerStats.stall_ms; null in a step where no
 *   beacon carried it (older SDKs), never 0 for unknown.
 * Both are null in a step without beacons.
 */
export const STALL_METRIC_SERIES = {
  underruns: { unit: 'count', label: 'Underruns' },
  stall_ms: { unit: 'ms', label: 'Time paused' },
} as const;

export type StallMetricSeriesName = keyof typeof STALL_METRIC_SERIES;
export const STALL_SERIES_NAMES: readonly StallMetricSeriesName[] = ['underruns', 'stall_ms'];

/** A series name of METRIC_SERIES or STALL_METRIC_SERIES. */
export type AnyMetricSeriesName = MetricSeriesName | StallMetricSeriesName;

/** A stall series (`stall_series` of a metrics response): a MetricSeries with a StallMetricSeriesName. */
export interface StallSeries extends Omit<MetricSeries, 'name'> {
  name: StallMetricSeriesName;
  /**
   * On the `stall_ms` series only (wave 4), one value per point of `points`
   * (same timestamps): how many of the step's underruns `stall_ms` measures,
   * i.e. the underruns of the listeners whose beacons carry stall_ms, summed
   * as `underruns` is. Fewer than the `underruns` series' value at that
   * point means some pauses' length is unknown (older SDKs): "length unknown
   * for some". Null where stall_ms is null, and where the record predates
   * wave 4 (10 s points before the deploy, minute rollups before migration
   * 0008). Served wherever `stall_ms` is: from the 10 s points, the minute
   * rollups beyond 6 h, and a stream's (or the project's own) beacons.
   */
  stall_ms_underruns?: MetricPoint[];
  /**
   * On the `stall_ms` series only (wave 4), per point: listeners (sessions)
   * whose beacons carried stall_ms. From the 10 s points and the minute
   * rollups it is the most of any 10 s point (or minute) of the step, not a
   * distinct count over the step; from a stream's (or the project's own)
   * beacons, the distinct sessions of the step.
   *
   * 0 where the step has beacons (`underruns` not null) none of which
   * carried stall_ms. So `stall_ms_listeners` 0 with `underruns` > 0 at a
   * point means "no listener reports the length" (a chart can say "length
   * not reported" there); `stall_ms` is then null. Since wave 5 this holds
   * wherever the series is served, also for records from before wave 4
   * whose stall_ms is null (no listener reported it then either). Null
   * without beacons, and for records from before wave 4 in which some
   * listener did report stall_ms (how many was not recorded).
   */
  stall_ms_listeners?: MetricPoint[];
}

/**
 * Stalls of one stream's listeners over a span (StreamMetricsResponse.stalls,
 * StreamListenersResponse.stalls), of a project's own listeners in a
 * Wavey Cloud region (HostedMetricsResponse.stalls), or of every listener
 * on a cloud (MetricsResponse.stalls, wave 5), enough for "1 of 3
 * paused while playing, about 40 ms each, 0.2 s in all". From the beacons
 * within the last STREAM_METRICS_WINDOW_S only.
 *
 * The listener counts are DISTINCT SESSIONS OVER THE WHOLE SPAN, not a peak
 * or a count at one time: a listener who left and one who joined later are
 * two, and a reconnect (a new session) counts again. So over 30 minutes
 * `listeners` may exceed the most that listened at once (the `listeners`
 * series, StreamMetricsLatest.listeners).
 */
export interface StallSummary {
  /** The span read: the asked range, within the last STREAM_METRICS_WINDOW_S. */
  from_ms: number;
  to_ms: number;
  /** Distinct listener sessions that beaconed at any time in the span (not the peak, not now). */
  listeners: number;
  /** Of those, the ones with at least one underrun in the span (distinct sessions too). */
  listeners_stalled: number;
  /** Underruns in the span, every listener. */
  underruns: number;
  /**
   * ms of silence while playing in the span, summed over the listeners whose
   * beacons carry stall_ms; null when none does (older SDKs), not 0.
   */
  stall_ms: number | null;
  /** Distinct listener sessions whose beacons in the span carried stall_ms. */
  stall_ms_listeners: number;
  /**
   * Underruns of those listeners: stall_ms / stall_ms_underruns is the
   * average pause ("about 40 ms each"); null with stall_ms.
   */
  stall_ms_underruns: number | null;
}

/**
 * One region's StallSummary (MetricsResponse.stalls_by_region, wave 6): the
 * same fields and rules, over that region's beacons only. A listener heard
 * in two regions over the span counts in both, so the regions' `listeners`
 * may add up to more than the cloud's.
 *
 * Every region with a listener in the span is listed, also one whose
 * figures equal the whole (wave 8, 11.9, documented): with listeners in one
 * region only, the list has that one entry, equal to `stalls` field for
 * field. An empty list means no listener in the span (or, with `region=`,
 * none in that region), never "the same as the whole".
 */
export interface RegionStallSummary extends StallSummary {
  region: string;
}

export function isStallSeriesName(value: unknown): value is StallMetricSeriesName {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(STALL_METRIC_SERIES, value);
}

/** The unit of any series name. */
export function seriesUnit(name: AnyMetricSeriesName): MetricUnit {
  return isStallSeriesName(name) ? STALL_METRIC_SERIES[name].unit : METRIC_SERIES[name].unit;
}

/** [ts_ms, value]; null where there is no data (uPlot draws a gap). */
export type MetricPoint = [number, number | null];

export interface MetricSeries {
  name: MetricSeriesName;
  /** null = all regions. */
  region: string | null;
  unit: MetricUnit;
  points: MetricPoint[];
  /** Set when the series is one stream's (MetricsQuery.stream). */
  stream_id?: string;
  /**
   * Set by hosted/metrics: 'hosted_region' for an aggregate over every
   * tenant in the region, 'project' for the calling project's own listeners.
   * 'stream' (wave 3) for one stream's own listeners (streams/{s}/metrics,
   * and clouds/{c}/metrics?stream=).
   */
  scope?: MetricSeriesScope;
  /**
   * Set when the series' older points come from another source than the
   * recent ones (hosted/metrics `listeners`, scope 'project', wave 3).
   * Absent otherwise.
   */
  history?: MetricSeriesHistory;
}

/**
 * MetricSeries.history: points whose step ends at or before `before_ms`
 * (now minus STREAM_METRICS_WINDOW_S) are not 10 s beacon counts but come
 * from the minute usage records (`source: 'usage_minutes'`, one value per
 * minute, `resolution_s` 60). `value: 'peak_listeners'`: the most listeners
 * counted in each minute, as /usage's peak_listeners (the edges' count of the
 * region shared out by beaconing listeners, or the project's distinct
 * beaconing sessions in that minute, whichever is higher), the maximum over
 * the minutes a step overlaps: with a step under a minute (10 s), each step
 * of a minute repeats that minute's peak, as a level may. A minute the
 * region's cloud recorded without the project's listeners is 0; one with no
 * record at all is null.
 */
export interface MetricSeriesHistory {
  before_ms: number;
  source: 'usage_minutes';
  resolution_s: number;
  /**
   * 'peak_listeners' (the `listeners` series, above); 'sum' (wave 4, the
   * project's own stall series on hosted/metrics): each point sums the
   * counts of the minutes that START in its step (underruns, ms paused, and
   * on `stall_ms` its stall_ms_underruns; stall_ms_listeners is the most of
   * those minutes), null where the project recorded no minute (no beacons
   * of its own). Each minute counts once whatever the step (wave 5, 8.2):
   * with a step under a minute (10 s) the minute's figures are on the step
   * its start lies in and its other steps are null, so summing the points
   * gives the right total. (Before wave 5 each 10 s step repeated the
   * whole minute's sum.) The cloud metrics' minute rollups beyond 6 h, whose
   * steps are 60 s or more, count each minute in the step its start lies in
   * too.
   */
  value: 'peak_listeners' | 'sum';
}

/**
 * `details` of the 400 `bad_request` for a series an endpoint does not serve
 * (an unknown name, or one without data at that scope: streams/{s}/metrics,
 * hosted/metrics, clouds/{c}/metrics?stream=). The message is unchanged.
 */
export interface UnsupportedSeriesDetails {
  /** The series refused, as asked. */
  series: string[];
  /** The series this endpoint serves (here); for stall_series, STALL_SERIES_NAMES. */
  known: AnyMetricSeriesName[];
}

/** MetricSeries.scope: whose listeners a series counts. */
export type MetricSeriesScope = 'hosted_region' | 'project' | 'stream';

/** Series a stream has its own data for (from its listeners' beacons). */
export const STREAM_METRIC_SERIES: readonly MetricSeriesName[] = ['listeners', 'p50', 'p99', 'loss', 'first_audio'];

/**
 * How far back a stream's own series go: they are computed from the raw
 * listener beacons, which the API keeps this long (the per-region series
 * are kept LIVE_RETENTION_S as 10 s points, then as minute rollups).
 */
export const STREAM_METRICS_WINDOW_S = 30 * 60;

/**
 * A listener session counts as listening now when its last stats beacon is
 * at most this old (beacons come every LIMITS.listenerStatsIntervalS).
 */
export const LIVE_LISTENER_WINDOW_S = 15;

/** Live listener QoE (the overview's tiles, /live's qoe) covers this window. */
export const LIVE_QOE_WINDOW_S = 60;

/** Live points kept by the CloudLive object: 6 h of 10 s points. */
export const LIVE_POINT_STEP_S = 10;
export const LIVE_RETENTION_S = 6 * 3600;

// ---- validation (inputs from agents and browsers) ----

function num(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function optNum(o: Record<string, unknown>, k: string, path: string, out: string[]): void {
  if (o[k] !== undefined && !num(o[k])) out.push(`${path}.${k} must be a number`);
}

function str(o: Record<string, unknown>, k: string, path: string, out: string[]): void {
  if (typeof o[k] !== 'string') out.push(`${path}.${k} must be a string`);
}

function oneOf(o: Record<string, unknown>, k: string, allowed: readonly string[], path: string, out: string[]): void {
  if (typeof o[k] !== 'string' || !allowed.includes(o[k] as string)) {
    out.push(`${path}.${k} must be one of ${allowed.join('|')}`);
  }
}

/** Structural checks for a posted snapshot; empty when valid. */
export function cloudSnapshotProblems(value: unknown): string[] {
  const out: string[] = [];
  if (!isObject(value)) return ['snapshot must be an object'];
  str(value, 'cloud_id', 'snapshot', out);
  if (!num(value['ts_ms'])) out.push('snapshot.ts_ms must be a number');
  str(value, 'kit', 'snapshot', out);
  for (const k of ['nodes', 'regions', 'streams', 'alerts'] as const) {
    if (!Array.isArray(value[k])) out.push(`snapshot.${k} must be an array`);
  }
  if (value['links'] !== undefined && !Array.isArray(value['links'])) out.push('snapshot.links must be an array');
  if (out.length > 0) return out;

  (value['nodes'] as unknown[]).forEach((n, i) => {
    const p = `nodes[${i}]`;
    if (!isObject(n)) return void out.push(`${p} must be an object`);
    for (const k of ['name', 'region', 'site', 'plan', 'ipv4']) str(n, k, p, out);
    oneOf(n, 'role', NODE_ROLES, p, out);
    oneOf(n, 'state', NODE_STATES, p, out);
    for (const k of ['uptime_s', 'cpu', 'rx_bps', 'tx_bps', 'lat', 'lon']) optNum(n, k, p, out);
    const l = n['listeners'];
    if (!isObject(l) || !num(l['udp']) || !num(l['wt']) || !num(l['hls'])) out.push(`${p}.listeners must be {udp, wt, hls}`);
    const e = n['endpoints'];
    if (e !== undefined) {
      if (!isObject(e)) out.push(`${p}.endpoints must be an object`);
      else {
        for (const k of ['hls', 'wt'] as const) {
          if (e[k] !== undefined && (typeof e[k] !== 'string' || !/^https:\/\//.test(e[k] as string))) out.push(`${p}.endpoints.${k} must be an https URL`);
        }
        const h = e['wt_cert_hashes'];
        if (h !== undefined && (!Array.isArray(h) || h.some((x) => typeof x !== 'string'))) out.push(`${p}.endpoints.wt_cert_hashes must be strings`);
        const ing = e['ingest'];
        if (ing !== undefined && (!isObject(ing) || typeof ing['host'] !== 'string' || !num(ing['port']))) out.push(`${p}.endpoints.ingest must be {host, port}`);
      }
    }
  });
  (value['regions'] as unknown[]).forEach((r, i) => {
    const p = `regions[${i}]`;
    if (!isObject(r)) return void out.push(`${p} must be an object`);
    str(r, 'region', p, out);
    str(r, 'site', p, out);
    for (const k of ['edges', 'edges_ready', 'forwarders', 'listeners', 'tx_bps']) {
      if (!num(r[k])) out.push(`${p}.${k} must be a number`);
    }
    for (const k of ['p50_ms', 'p99_ms', 'loss_ppm', 'first_audio_ms']) optNum(r, k, p, out);
  });
  (value['streams'] as unknown[]).forEach((s, i) => {
    const p = `streams[${i}]`;
    if (!isObject(s)) return void out.push(`${p} must be an object`);
    str(s, 'mesh_stream_id', p, out);
    if (typeof s['live'] !== 'boolean') out.push(`${p}.live must be a boolean`);
    if (!num(s['listeners'])) out.push(`${p}.listeners must be a number`);
    optNum(s, 'head_age_ms', p, out);
    if (s['aep1_session_id'] !== undefined && (typeof s['aep1_session_id'] !== 'string' || !/^\d{1,20}$/.test(s['aep1_session_id']))) {
      out.push(`${p}.aep1_session_id must be a decimal string`);
    }
  });
  ((value['links'] as unknown[] | undefined) ?? []).forEach((l, i) => {
    const p = `links[${i}]`;
    if (!isObject(l)) return void out.push(`${p} must be an object`);
    str(l, 'from', p, out);
    str(l, 'to', p, out);
    oneOf(l, 'state', ['up', 'degraded', 'down'], p, out);
    optNum(l, 'rtt_ms', p, out);
  });
  (value['alerts'] as unknown[]).forEach((a, i) => {
    const p = `alerts[${i}]`;
    if (!isObject(a)) return void out.push(`${p} must be an object`);
    oneOf(a, 'severity', ALERT_SEVERITIES, p, out);
    str(a, 'code', p, out);
    str(a, 'message', p, out);
  });
  return out;
}

/** Structural checks for a listener stats beacon; empty when valid. */
export function listenerStatsProblems(value: unknown): string[] {
  const out: string[] = [];
  if (!isObject(value)) return ['stats must be an object'];
  const p = 'stats';
  for (const k of ['session_id', 'edge', 'region']) str(value, k, p, out);
  oneOf(value, 'lane', LANES, p, out);
  for (const k of ['ts_ms', 'underruns', 'lost_parts', 'received_parts', 'bytes']) {
    if (!num(value[k])) out.push(`${p}.${k} must be a number`);
  }
  for (const k of ['latency_ms', 'first_audio_ms', 'buffer_ms']) optNum(value, k, p, out);
  if (value['stall_ms'] !== undefined && !(num(value['stall_ms']) && (value['stall_ms'] as number) >= 0)) out.push(`${p}.stall_ms must be a number >= 0`);
  if (typeof value['playing'] !== 'boolean') out.push(`${p}.playing must be a boolean`);
  return out;
}

// ---- small aggregation helpers shared by the API's CloudLive and the dashboard ----

/** Nearest-rank percentile (p in 0..100) of unsorted values; undefined when empty. */
export function percentile(values: readonly number[], p: number): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil((p / 100) * sorted.length)));
  return sorted[rank - 1];
}

/** Loss in parts per million from cumulative part counters. */
export function lossPpm(lost: number, received: number): number {
  const total = lost + received;
  return total <= 0 ? 0 : Math.round((lost / total) * 1_000_000);
}
