// Media sessions: where a listener plays from and where a publisher sends to.

import type { ListenerStats } from '../telemetry';
import type { Codec } from './streams';

export type LanePreference = 'auto' | 'webtransport' | 'hls';

export interface ClientInfo {
  /** e.g. "@wavey/listener". */
  sdk: string;
  version: string;
  /** Browser user agent or platform, trimmed to 256 chars. */
  platform?: string;
}

// POST /v1/listen  (Authorization: Bearer <access token with a listen grant>)
export interface ListenRequest {
  /** Default 'auto'. */
  lane?: LanePreference;
  /** Defaults to the token's grants.stream.name. */
  stream?: string;
  client?: ClientInfo;
  /** Edges to avoid (after a failure), by node name. */
  exclude_edges?: string[];
  /** Optional allowlist of specific edge node names to play from (intersected with the stream's distribution_edges). */
  edges?: string[];
  /** Prefer this region's edges (its position stands in for the caller's location). */
  region?: string;
}

export interface WebTransportLane {
  /** https URL of the edge's WebTransport endpoint for this stream. */
  url: string;
  /** For short-lived certificates (serverCertificateHashes), base64 SHA-256. */
  cert_hashes?: string[];
  /**
   * AEP1 session id of the publication (decimal u64), sent in the edge's
   * `WAVEY-AUDIO-EPOCH/2 <id>` subscription. Without it the listener sends
   * the unscoped v1 subscription and filters datagrams itself.
   */
  aep1_session_id?: string;
}

export interface HlsLane {
  /** LL-HLS multivariant or media playlist URL. */
  url: string;
}

export interface ListenEdge {
  node: string;
  region: string;
  site: string;
  /** From the caller's location (Cloudflare request.cf) to the region. */
  distance_km: number | null;
  /** 0..1, listeners relative to the edge's capacity. */
  load: number;
  lanes: { wt?: WebTransportLane; hls?: HlsLane };
}

export interface ListenStreamInfo {
  id: string;
  name: string;
  codec: Codec;
  frame_us: number;
  bitrate: number;
  channels: 1 | 2;
  sample_rate: number;
}

export interface ListenResponse {
  session_id: string;
  stream: ListenStreamInfo;
  /** Best first; the SDK tries them in order. */
  edges: ListenEdge[];
  /** Absolute URL for stats beacons. */
  stats_url: string;
  /**
   * Opaque key that authenticates beacons for this session. Beacons use
   * navigator.sendBeacon, which cannot set an Authorization header, so the
   * key travels in the body.
   */
  stats_key: string;
  stats_interval_s: number;
  /** Re-call /v1/listen before this many seconds pass (edges may change). */
  ttl_s: number;
  /**
   * The API's clock (Unix ms) when it answered. Listeners use it, with the
   * request's round trip, to correct their own clock for latency estimates.
   */
  server_time_ms?: number;
  /** Signed 56-byte NTL1 capability ticket (75-char base64url) for edge auth. */
  edge_ticket?: string;
}

// POST /v1/listen/stats  (no Authorization header; session_id + stats_key in the body)
export interface ListenStatsRequest {
  session_id: string;
  stats_key: string;
  /** Oldest first, at most LIMITS.maxListenerStatsPerPost. */
  samples: ListenerStats[];
  /** Set on the last beacon (page hide / stop()). */
  ended?: boolean;
}

export interface ListenStatsResponse {
  ok: true;
  /** Present when the listener's edge is draining or unhealthy: move to one of these. */
  move?: { reason: 'draining' | 'unhealthy' | 'rebalance'; edges: ListenEdge[] };
}

// POST /v1/publish  (Authorization: Bearer <access token with a publish grant>)
export interface PublishRequest {
  /** Defaults to the token's grants.stream.name. */
  stream?: string;
  /** Must match the stream's codec when given. */
  codec?: Codec;
  /**
   * Public address the publisher sends from, when the API cannot see it
   * (e.g. the call goes through a proxy). Default: the caller's address.
   */
  source_ip?: string;
  /**
   * Specific edge node names this publication should distribute to (e.g. ["lon-edge-1", "tok-edge-1"]).
   * Persists to the stream's distribution_edges; pass [] to reset to all ready edges.
   */
  edges?: string[];
  /**
   * Specific Wavey regions this publication should distribute to (e.g. ["gb-lon", "ap-northeast"]).
   * Persists to the stream's distribution_regions; pass [] to reset to all active regions.
   */
  regions?: string[];
  client?: ClientInfo;
}

export interface IngestTarget {
  host: string;
  port: number;
  proto: 'aep1-udp';
  role: 'primary' | 'standby';
  region: string;
}

export interface PublishResponse {
  stream: ListenStreamInfo;
  mesh_stream_id: string;
  ingest: IngestTarget[];
  /** AEP1 epoch length in samples at 48 kHz. */
  epoch_samples: number;
  codec: Codec;
  /** The address admitted to the contributor's ingest port. */
  admitted: string;
  /**
   * False while the agent is still opening the firewall for `admitted`;
   * retry after `retry_after_s`. Sending before then is dropped.
   */
  ready: boolean;
  retry_after_s?: number;
  /** ISO time the admission lapses unless publish is called again. */
  expires_at: string;
  /** Resolved active edge node names distributing this stream right now. */
  distribution_edges?: string[];
  /** Resolved active regions distributing this stream right now. */
  distribution_regions?: string[];
  /** Signed 56-byte NTL1 capability ticket (75-char base64url) for publish auth. */
  edge_ticket?: string;
}
