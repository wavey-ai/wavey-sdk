// Wavey Cloud, hosted multi-tenant mode (PLAN M4): Wavey-run regional clouds
// shared by many projects, the plans and quotas that bound each project's use
// of them, and the per-day billing records (estimates only: no payments are
// taken during the preview).
//
// - Staff attach a running hosted cloud (kind 'hosted', run by Wavey's agent)
//   to a region. A project creates a stream with `cloud: 'hosted'` (or a list
//   of preferred `regions`) and the API places it on the hosted cloud of the
//   region, with an AEP1 group unique across every project on that cloud.
// - Tokens of one project never reach another project's streams: streams are
//   looked up by the token's project.
// - Quotas (max streams, max concurrent listeners, max publish-minutes per
//   UTC day) apply to a project's hosted streams and answer 429
//   quota_exceeded.

import type { CostEstimate, PricingRates } from '../pricing';
import type { CloudCaps } from '../topology';
import type { MetricSeries, RegionStallSummary, StallMetricSeriesName, StallSeries, StallSummary } from '../telemetry';
import type { CloudStatus } from './clouds';
import type { IsoTime } from './common';

/** The cloud selector for a stream on Wavey Cloud (StreamCreateRequest.cloud). */
export const HOSTED_CLOUD = 'hosted' as const;

// ---- plans and quotas ----

export interface PlanLimits {
  /** Streams placed on Wavey Cloud (hosted) at once. */
  max_streams: number;
  /** Listener sessions open at once across the project's hosted streams. */
  max_concurrent_listeners: number;
  /** Publish-minutes per UTC day across the project's hosted streams. */
  max_publish_minutes_per_day: number;
}

export interface Plan extends PlanLimits {
  /** e.g. "preview". */
  id: string;
  name: string;
  updated_at: IsoTime;
}

/** The plan every project is on until staff move it (and the fallback when the row is missing). */
export const PREVIEW_PLAN_ID = 'preview';

export const PREVIEW_PLAN_LIMITS: Readonly<PlanLimits> = {
  max_streams: 10,
  max_concurrent_listeners: 500,
  max_publish_minutes_per_day: 2880,
};

/** Per-project overrides set by staff; null fields fall back to the plan. */
export interface QuotaOverrides {
  max_streams: number | null;
  max_concurrent_listeners: number | null;
  max_publish_minutes_per_day: number | null;
  /**
   * Highest `caps.max_hourly_usd` a non-staff user of the project may give a
   * cloud (create or update); null: DEFAULT_CAPS.max_hourly_usd. Always sent
   * by the API (absent only from older APIs).
   */
  max_cloud_hourly_usd?: number | null;
  /** Highest `caps.max_nodes` likewise; null: DEFAULT_CAPS.max_nodes. */
  max_cloud_nodes?: number | null;
}

export interface QuotaUsage {
  streams: number;
  concurrent_listeners: number;
  publish_minutes_today: number;
}

// GET /v1/projects/{project}/quota
export interface QuotaResponse {
  project_id: string;
  plan: Plan;
  overrides: QuotaOverrides;
  /** What applies: the overrides over the plan. */
  limits: PlanLimits;
  usage: QuotaUsage;
  /** Quotas bound Wavey Cloud (hosted) streams; a project's own BYO clouds are not limited by them. */
  scope: 'hosted';
  /**
   * The highest caps a non-staff user may give one of the project's clouds:
   * the cloud cap overrides, else DEFAULT_CAPS. Absent from older APIs.
   */
  cloud_caps?: CloudCaps;
}

// GET /v1/admin/plans -> List<Plan>
// PUT /v1/admin/plans/{plan}  (creates or updates)
export interface PlanPutRequest extends PlanLimits {
  name?: string;
}

export interface AdminProject {
  id: string;
  name: string;
  slug: string;
  org_id: string;
  org_name: string;
  plan_id: string;
  overrides: QuotaOverrides;
  limits: PlanLimits;
  hosted_streams: number;
  /** As QuotaResponse.cloud_caps. Absent from older APIs. */
  cloud_caps?: CloudCaps;
  created_at: IsoTime;
}

// GET /v1/admin/projects?q= -> List<AdminProject>
// PUT /v1/admin/projects/{project}/quota -> AdminProject
export interface ProjectQuotaPutRequest {
  plan_id?: string;
  max_streams?: number | null;
  max_concurrent_listeners?: number | null;
  max_publish_minutes_per_day?: number | null;
  /** Cloud cap ceiling for the project's non-staff users (> 0); null clears it (back to DEFAULT_CAPS). */
  max_cloud_hourly_usd?: number | null;
  /** Integer >= 1; null clears it. */
  max_cloud_nodes?: number | null;
}

// ---- hosted regions ----

export interface HostedRegion {
  region: string;
  cloud_id: string;
  cloud_name: string;
  /** The project (in Wavey's org) that owns the cloud. */
  cloud_project_id: string;
  cloud_status: CloudStatus;
  enabled: boolean;
  /** Streams of other projects placed on the cloud. */
  tenant_streams: number;
  created_by: string;
  updated_at: IsoTime;
}

// GET /v1/admin/hosted-regions -> List<HostedRegion>
// PUT /v1/admin/hosted-regions/{region}
export interface HostedRegionPutRequest {
  /** A hosted cloud (kind 'hosted') that is running and has the region. */
  cloud_id: string;
  /** Default true. False stops new placements (placed streams stay). */
  enabled?: boolean;
}
// DELETE /v1/admin/hosted-regions/{region} -> Deleted (placed streams stay on their cloud)

export interface HostedCloudCandidate {
  id: string;
  name: string;
  project_id: string;
  status: CloudStatus;
  regions: string[];
  /** Regions this cloud currently serves as Wavey Cloud. */
  hosted_regions: string[];
  hourly_usd: number;
}
// GET /v1/admin/hosted-clouds -> List<HostedCloudCandidate>

/** A region open for placement (what a project sees). */
export interface HostedRegionAvailability {
  region: string;
  display: string;
  available: boolean;
}

// GET /v1/hosted/regions
export interface HostedRegionsResponse {
  items: HostedRegionAvailability[];
}

// ---- latency of the hosted cloud serving a project ----

/**
 * Series a project on Wavey Cloud may read of the hosted cloud serving it:
 * latency and quality only, aggregated over everyone the cloud serves in the
 * region. Nothing that tells one tenant about another (listener counts,
 * egress, CPU, edges) and nothing of Wavey's infrastructure (the cloud's id,
 * price or nodes).
 */
export const HOSTED_METRIC_SERIES = ['p50', 'p99', 'loss', 'first_audio'] as const;
export type HostedMetricSeriesName = (typeof HOSTED_METRIC_SERIES)[number];

/**
 * Series of the project's OWN listeners on the hosted cloud in the region
 * (MetricSeries.scope 'project'): from its sessions' beacons only, for the
 * last STREAM_METRICS_WINDOW_S. Older points (wave 3) come from the
 * project's minute usage records in the region, per-minute peaks (see
 * MetricSeries.history); before wave 3 they were null. Never another
 * tenant's count.
 */
export const HOSTED_PROJECT_SERIES = ['listeners'] as const;
export type HostedProjectSeriesName = (typeof HOSTED_PROJECT_SERIES)[number];

// GET /v1/projects/{project}/hosted/metrics?region=&series=p50,p99&from=&to=&step=
export interface HostedMetricsQuery {
  /** A Wavey Cloud region; default the region of the project's newest hosted stream. */
  region?: string;
  /** Comma-separated in the query string; default p50. HOSTED_METRIC_SERIES and HOSTED_PROJECT_SERIES; 400 otherwise. */
  series?: (HostedMetricSeriesName | HostedProjectSeriesName)[];
  /** ms since epoch; default now - 1 h. */
  from?: number;
  /** ms since epoch; default now. */
  to?: number;
  /** Seconds per point, as for cloud metrics. */
  step?: number;
  /**
   * Stall series (STALL_METRIC_SERIES: underruns, stall_ms), comma-separated
   * in the query string; answered in the response's `stall_series`. 400 on
   * another name. Ignored by APIs before wave 3.
   */
  stall_series?: StallMetricSeriesName[];
  /**
   * Several regions in one read (wave 10), comma-separated in the query
   * string, at most HOSTED_METRICS_MAX_REGIONS (each once): the response's
   * `by_region` has one entry per region, in this order, each as an answer
   * for `region=` that region would give it (the same series, stall series,
   * from, to and step). Without `region`, the answer's own region is the
   * first. 400 for a name that is not a region, an empty list or too many;
   * 404 when one has no Wavey Cloud cloud, as for `region`. Ignored by older
   * APIs (no `by_region`).
   */
  regions?: string[];
}

export interface HostedMetricsResponse {
  project_id: string;
  /** The region the series are for. */
  region: string;
  from_ms: number;
  to_ms: number;
  step_s: number;
  /**
   * In the order asked. Each has `scope`: 'hosted_region' (HOSTED_METRIC_SERIES:
   * aggregates of the hosted cloud in the region, every tenant's listeners,
   * never one tenant's) or 'project' (HOSTED_PROJECT_SERIES: this project's
   * own listeners only).
   */
  series: MetricSeries[];
  /** The scope of the latency and quality series (each series also has its own). */
  scope: 'hosted_region';
  /** The values now, whatever series were asked for. Absent from older APIs. */
  latest?: HostedMetricsLatest;
  /**
   * Sent when stall_series was asked: the project's OWN listeners in the
   * region (scope 'project'), from their beacons for the last
   * STREAM_METRICS_WINDOW_S. Older points (wave 4; null before) come from
   * the project's own minute usage records in the region, summed per step
   * (MetricSeries.history with value 'sum'); null where it recorded none.
   * Never another tenant's.
   */
  stall_series?: StallSeries[];
  /**
   * The stalls of the project's OWN listeners in the region (every stream of
   * the project there; never another tenant's) over the asked range within
   * the last STREAM_METRICS_WINDOW_S, whatever series were asked: "1 of 3
   * paused while playing". The same fields as StreamMetricsResponse.stalls.
   * Always sent since wave 4; absent from older APIs.
   */
  stalls?: StallSummary;
  /**
   * The same figures per region (wave 8), for a project with Wavey Cloud
   * listeners in several regions: the project's OWN listener sessions on
   * every Wavey Cloud (hosted, shared) cloud it had listeners on, over the
   * same range as `stalls`, one entry per region of their beacons, sorted by
   * region. Every region, whatever `region` this answer is for (the
   * response's `region` picks the hosted cloud and the aggregates, not this
   * list). Each entry has the fields and rules of StallSummary over that
   * region's beacons (a session on one cloud counts once per region it was
   * heard in; sessions on two clouds add up). When all the project's
   * listeners are on this answer's cloud, the entry for `region` equals
   * `stalls`. Never another tenant's sessions. Empty with no listener.
   * Always sent since wave 8; absent from older APIs.
   */
  stalls_by_region?: RegionStallSummary[];
  /**
   * The figures of `stalls` over ALL the project's own listeners on Wavey
   * Cloud (wave 9): its sessions on every Wavey Cloud cloud, in every region,
   * over the same range, each session counted once (unlike
   * stalls_by_region, where a session heard in two regions counts in both,
   * so the entries can add up to more). Whatever `region` this answer is
   * for. "N of M paused" for the whole project on Wavey Cloud. Zeros (and
   * stall_ms null) with no listener. Never another tenant's sessions.
   * Always sent since wave 9; absent from older APIs.
   */
  stalls_all?: StallSummary;
  /**
   * `latest` per region (wave 9), for each region where the project has a
   * listener now on any Wavey Cloud cloud, sorted by region; empty with
   * nobody. Each entry has `region` and the fields of HostedMetricsLatest:
   * `listeners` and the four pause figures are the project's OWN listeners
   * heard in that region, summed over every Wavey Cloud cloud (as
   * stalls_by_region); p50, p99, loss and first_audio are the region's
   * aggregates over every tenant on the cloud this endpoint reads for
   * `region=` that region (null when no Wavey Cloud cloud serves it). When
   * all the project's listeners heard in a region are on that region's
   * cloud, its entry (but for `stalls`) equals the `latest` of an answer for that region.
   * Whatever `region` this answer is for, so a page's per-region cards and
   * the by-region list come from one read. Never another tenant's sessions.
   * Always sent since wave 9; absent from older APIs.
   *
   * Since wave 10 it also lists, with no listener now (listeners 0, the
   * pause figures 0, 0, null, 0; the aggregates still the region's), every
   * region where the project has a Wavey Cloud stream, every region in
   * stalls_by_region, the answer's `region` and each of `regions=`; and each
   * entry carries `stalls` (HostedRegionLatest.stalls). So it is empty only
   * for a project with no Wavey Cloud stream and no listener (an answer for
   * a region always lists that region).
   */
  latest_by_region?: HostedRegionLatest[];
  /** Sent when `regions=` was asked (wave 10): one entry per asked region, in that order (HostedRegionMetrics). */
  by_region?: HostedRegionMetrics[];
}

/** HostedMetricsResponse.latest_by_region: one region now (wave 9). */
export interface HostedRegionLatest extends HostedMetricsLatest {
  region: string;
  /**
   * The stalls of the project's OWN listeners heard in this region over the
   * answer's span (wave 10): the region's entry of stalls_by_region, or
   * zeros (stall_ms null) over the same span when it has none. Absent from
   * older APIs.
   */
  stalls?: StallSummary;
}

/** The most regions one hosted metrics read answers in by_region (HostedMetricsQuery.regions, wave 10). */
export const HOSTED_METRICS_MAX_REGIONS = 6;

/**
 * HostedMetricsResponse.by_region: one asked region's series, stalls and
 * now (wave 10), exactly as an answer for `region=` that region gives them
 * (`series`, `stall_series` when asked, `stalls`, `latest`).
 */
export interface HostedRegionMetrics {
  region: string;
  series: MetricSeries[];
  stall_series?: StallSeries[];
  stalls: StallSummary;
  latest: HostedMetricsLatest;
}

/** HostedMetricsResponse.latest: the region now. */
export interface HostedMetricsLatest {
  /** Aggregates over every tenant's listeners in the region (as the series), over the last `window_s` (LIVE_QOE_WINDOW_S); null without beacons. */
  p50: number | null;
  p99: number | null;
  loss: number | null;
  first_audio: number | null;
  window_s: number;
  /** The project's OWN listeners in the region now: its sessions that beaconed in the last `listeners_window_s` (LIVE_LISTENER_WINDOW_S). */
  listeners: number;
  listeners_window_s: number;
  /**
   * The pause figures below (wave 7) are of the project's OWN listeners in
   * the region only, never another tenant's, with the definitions of
   * `/live`'s RegionQoe over the same window (`window_s`,
   * LIVE_QOE_WINDOW_S): the samples of the project's listener sessions not
   * ended, beaconed in the last `window_s`. All four are absent from older
   * APIs.
   *
   * `qoe_listeners`: those sessions (RegionQoe.listeners for the project
   * alone). It may differ from `listeners`, which counts the last
   * `listeners_window_s` (15 s) instead.
   */
  qoe_listeners?: number;
  /** The underruns of those listeners together over the window, per minute, to 0.01 (RegionQoe.underruns_per_min): their total, not per listener. */
  underruns_per_min?: number;
  /**
   * The ms they paused while playing over the window, per minute, to 0.01
   * (RegionQoe.stall_ms_per_min): their total, not per listener, summed over
   * the listeners whose SDK sends stall_ms; null when none of them did
   * (never 0 for unknown).
   */
  stall_ms_per_min?: number | null;
  /**
   * Of `qoe_listeners`, those whose beacons stall_ms_per_min sums
   * (RegionQoe.stall_ms_listeners); 0 when it is null. Above 0 and below
   * `qoe_listeners`: "length unknown for some"; equal to it, every
   * listener's length is known.
   */
  stall_ms_listeners?: number;
}

// ---- billing (estimates, no payments) ----

export interface BillingDay {
  /** YYYY-MM-DD (UTC). */
  day: string;
  listener_minutes: number;
  publish_minutes: number;
  gb_out: number;
  /** From the placeholder rates; not a charge. */
  est_usd: number;
  /** Always false during the preview. */
  final: boolean;
  computed_at: IsoTime;
}

export const BILLING_NOTICE = 'Estimates; no charges during preview.';

// GET /v1/projects/{project}/billing?from=&to=
export interface BillingQuery {
  /** YYYY-MM-DD (UTC), inclusive; default the first of this month. */
  from?: string;
  /** YYYY-MM-DD (UTC), inclusive; default today. */
  to?: string;
}

export interface BillingResponse {
  project_id: string;
  from: string;
  to: string;
  days: BillingDay[];
  totals: CostEstimate;
  rates: PricingRates;
  final: false;
  notice: string;
  /** Days are rolled up from the usage minutes by the cron (today's row is partial). */
  refreshed_every_s: number;
}
