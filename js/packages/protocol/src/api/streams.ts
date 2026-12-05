// Streams: one publisher, many listeners. A stream belongs to a project and
// is served by one cloud; the agent maps it to a mesh stream id.

import type { Lane, MetricSeries, MetricSeriesName, RegionStallSummary, StallMetricSeriesName, StallSeries, StallSummary } from '../telemetry';
import type { IsoTime } from './common';

export const CODECS = ['opus', 'opus-custom', 'flac', 'pcm'] as const;
/**
 * opus: standard Opus (interop, WebCodecs), 10 or 20 ms frames.
 * opus-custom: 1 ms Opus Custom (WebTransport lane, WASM decoder).
 * flac / pcm: lossless, delivered as audio.
 */
export type Codec = (typeof CODECS)[number];

export const STREAM_STATUSES = ['idle', 'live', 'ended'] as const;
export type StreamStatus = (typeof STREAM_STATUSES)[number];

/** Defaults per codec when a stream is created without frame/bitrate. */
export const CODEC_DEFAULTS: Readonly<Record<Codec, { frame_us: number; bitrate: number }>> = {
  opus: { frame_us: 10_000, bitrate: 128_000 },
  'opus-custom': { frame_us: 1_000, bitrate: 256_000 },
  flac: { frame_us: 10_000, bitrate: 0 },
  pcm: { frame_us: 1_000, bitrate: 1_536_000 },
};

/** The media clock every Wavey stream uses. */
export const SAMPLE_RATE = 48_000;

export interface Rendition {
  name: string;
  codec: Codec;
  frame_us: number;
  /** bits per second; 0 for variable (flac). */
  bitrate: number;
  mesh_stream_id: string | null;
}

export interface Stream {
  id: string;
  project_id: string;
  /** Unique within the project; what tokens name in grants.stream.name. */
  name: string;
  cloud_id: string | null;
  /** Assigned when the stream is placed on a cloud. */
  mesh_stream_id: string | null;
  codec: Codec;
  frame_us: number;
  bitrate: number;
  channels: 1 | 2;
  status: StreamStatus;
  renditions: Rendition[];
  /** Current listeners: max(beaconing sessions, the snapshot's count); absent when unknown. */
  listeners?: number;
  /** The two sources behind `listeners`, when known. */
  listener_sources?: { sessions: number; snapshot: number | null };
  /** Set when the stream is on Wavey Cloud (hosted): the region whose hosted cloud serves it. */
  hosted_region?: string;
  /** Optional allowlist of edge node names this stream distributes to; absent/null means all ready edges on the cloud. */
  distribution_edges?: string[] | null;
  /** Optional allowlist of region IDs this stream distributes to; absent/null means all active regions on the cloud. */
  distribution_regions?: string[] | null;
  started_at: IsoTime | null;
  ended_at: IsoTime | null;
  created_at: IsoTime;
}

// GET /v1/projects/{project}/streams -> List<Stream>
// POST /v1/projects/{project}/streams
export interface StreamCreateRequest {
  name: string;
  /** One of the project's own clouds. Not with `cloud` or `regions`. */
  cloud_id?: string;
  /** 'hosted': place on Wavey Cloud, in the project's region hint or the first open region. */
  cloud?: 'hosted';
  /** Wavey Cloud with these preferred regions, best first (implies cloud 'hosted'). */
  regions?: string[];
  /** Default 'opus'. */
  codec?: Codec;
  frame_us?: number;
  bitrate?: number;
  /** Default 2. */
  channels?: 1 | 2;
  /** Specific edge node names to distribute this stream to (e.g. ["lon-edge-1", "tok-edge-1"]). Omit/null for all edges. */
  distribution_edges?: string[] | null;
  /** Specific Wavey regions to distribute this stream to (e.g. ["gb-lon", "ap-northeast"]). Omit/null for all regions. */
  distribution_regions?: string[] | null;
  renditions?: Omit<Rendition, 'mesh_stream_id'>[];
}

// GET /v1/projects/{project}/streams/{stream} -> Stream   ({stream} is the id or the name)
// PATCH /v1/projects/{project}/streams/{stream}
export interface StreamUpdateRequest {
  cloud_id?: string | null;
  /** Move to Wavey Cloud (hosted); see StreamCreateRequest. */
  cloud?: 'hosted';
  regions?: string[];
  bitrate?: number;
  /** Update edge node allowlist; pass null or [] to distribute to all ready edges. */
  distribution_edges?: string[] | null;
  /** Update region allowlist; pass null or [] to distribute to all active regions. */
  distribution_regions?: string[] | null;
  renditions?: Omit<Rendition, 'mesh_stream_id'>[];
}

// DELETE /v1/projects/{project}/streams/{stream} -> Deleted (refused with conflict while live)

export interface ListenerSession {
  id: string;
  stream_id: string;
  identity: string;
  region: string;
  edge: string;
  lane: Lane;
  started_at: IsoTime;
  ended_at: IsoTime | null;
  latency_ms?: number;
  first_audio_ms?: number;
  loss_ppm?: number;
  underruns?: number;
  /** ms of silence while playing since play started (the last beacon's ListenerStats.stall_ms); absent when its SDK does not send it. */
  stall_ms?: number;
}

// GET /v1/projects/{project}/streams/{stream}/listeners
export interface StreamListenersQuery {
  region?: string;
  /** Only sessions still open. Default true. */
  active?: boolean;
  /**
   * Also send `stalls` (wave 4): the stream's stalls over the last
   * STREAM_METRICS_WINDOW_S, in `region` when given. Off by default, as it
   * reads the cloud's beacons once more. `true` (or `1`) asks for it; older
   * APIs ignore it.
   */
  stalls?: boolean;
  cursor?: string;
  limit?: number;
}

export interface StreamListenersResponse {
  stream_id: string;
  /** Listeners now: max(sessions, snapshot). */
  total: number;
  /** Sessions that beaconed in the last LIVE_LISTENER_WINDOW_S. */
  sessions?: number;
  /** The agent snapshot's count for the stream; null when it has none. */
  snapshot?: number | null;
  /** Sessions not yet closed (includes silent ones until the cron closes them). */
  open?: number;
  /** Beaconing sessions per region and lane. */
  by_region: { region: string; listeners: number }[];
  by_lane: { lane: Lane; listeners: number }[];
  items: ListenerSession[];
  next: string | null;
  /**
   * Sent with `stalls=true` only (wave 4): the stream's stalls over the last
   * STREAM_METRICS_WINDOW_S (in `region` when given), as
   * StreamMetricsResponse.stalls over that span, so a "paused while playing"
   * line takes one call. It covers every session in the span, not only this
   * page's `items`.
   */
  stalls?: StallSummary;
  /**
   * Sent with `stalls` (wave 7): the same split by region, from the same
   * read, as MetricsResponse.stalls_by_region: one entry per region with a
   * listener session of the stream in the span (none: empty), by region
   * name; with `region`, that region's entry alone. Only this stream's own
   * sessions (on Wavey Cloud, never another tenant's). Absent from older APIs.
   */
  stalls_by_region?: RegionStallSummary[];
}

// GET /v1/projects/{project}/streams/{stream}/metrics?series=&region=&from=&to=&step=
// One stream's own series from its listeners' beacons, wherever it is placed:
// one of the project's clouds or Wavey Cloud (hosted). Only that stream's
// sessions are read, so on a hosted cloud nothing of another tenant shows.
// The same series and window as .../clouds/{c}/metrics?stream=.
export interface StreamMetricsQuery {
  /** Comma-separated in the query string; only STREAM_METRIC_SERIES (400 otherwise); default listeners. */
  series?: MetricSeriesName[];
  /** One region's listeners; default all. */
  region?: string;
  /** ms since epoch; default now - 1 h. Points older than STREAM_METRICS_WINDOW_S are null. */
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
}

export interface StreamMetricsResponse {
  project_id: string;
  stream_id: string;
  /** The project's own cloud serving the stream; null on Wavey Cloud (Wavey's cloud is not named) or when not placed. */
  cloud_id: string | null;
  /** Set when the stream is on Wavey Cloud. */
  hosted_region: string | null;
  from_ms: number;
  to_ms: number;
  step_s: number;
  /** STREAM_METRICS_WINDOW_S: how far back the series have data. */
  window_s: number;
  /**
   * Each with stream_id and `scope: 'stream'` (this stream's own listeners
   * only). A stream on no cloud has no listeners in the window and no data
   * before it.
   */
  series: MetricSeries[];
  /** The stream's figures now, whatever series were asked (and in `region` when given). Absent from older APIs. */
  latest?: StreamMetricsLatest;
  /** Sent when stall_series was asked: this stream's listeners (scope 'stream'), the last STREAM_METRICS_WINDOW_S. */
  stall_series?: StallSeries[];
  /**
   * The stream's stalls over the asked range within the last
   * STREAM_METRICS_WINDOW_S (and in `region` when given), always sent:
   * "1 of 3 paused while playing, about 40 ms each, 0.2 s in all". Absent
   * from older APIs.
   */
  stalls?: StallSummary;
  /**
   * `stalls` split by region (wave 7), from the same read, as
   * MetricsResponse.stalls_by_region: one entry per region with a listener
   * session of the stream in the span (none, or a stream on no cloud:
   * empty), by region name; with `region`, that region's entry alone. Each
   * entry has the same fields and rules as `stalls` over that region's
   * beacons; a listener heard in two regions counts in both. Only this
   * stream's own sessions, so on Wavey Cloud never another tenant's. Always
   * sent with `stalls`; absent from older APIs.
   */
  stalls_by_region?: RegionStallSummary[];
}

/** StreamMetricsResponse.latest: the stream now, from its own listeners only. */
export interface StreamMetricsLatest {
  /** Over the stream's listeners' beacons of the last `window_s` (LIVE_QOE_WINDOW_S); null without beacons. */
  p50: number | null;
  p99: number | null;
  loss: number | null;
  first_audio: number | null;
  window_s: number;
  /** The stream's listeners that beaconed in the last `listeners_window_s` (LIVE_LISTENER_WINDOW_S). */
  listeners: number;
  listeners_window_s: number;
  /**
   * "Paused in the last minute" (wave 8): the four figures of
   * HostedMetricsLatest (wave 7), with `/live`'s RegionQoe definitions, over
   * this stream's own listener sessions not ended that beaconed in the last
   * `window_s` (in `region` when asked; on Wavey Cloud never another
   * tenant's). `qoe_listeners`: those sessions (compare the others with it,
   * not with `listeners`, which counts the last 15 s); `underruns_per_min`:
   * their underruns together per minute, to 0.01; `stall_ms_per_min`: the ms
   * they paused while playing per minute, summed over those whose SDK sends
   * stall_ms, null when none did; `stall_ms_listeners`: of `qoe_listeners`,
   * those it sums (0 when it is null; above 0 and below `qoe_listeners`:
   * "length unknown for some"). Nobody: 0, 0, null, 0 (also for a stream on
   * no cloud). Absent from older APIs.
   */
  qoe_listeners?: number;
  underruns_per_min?: number;
  stall_ms_per_min?: number | null;
  stall_ms_listeners?: number;
}
