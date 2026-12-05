//! Strongly-typed Wavey Cloud API request and response models.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct List<T> {
    pub items: Vec<T>,
    pub next: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Deleted {
    pub id: String,
    pub deleted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OkResponse {
    pub ok: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HealthResponse {
    pub ok: bool,
    pub service: String,
}

// ---- Projects ----

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    pub id: String,
    pub org_id: Option<String>,
    pub slug: String,
    pub name: String,
    pub region_hint: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ProjectCreateRequest {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slug: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub region_hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiKey {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub last_used_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiKeyCreateResponse {
    pub id: String,
    pub name: String,
    pub secret: String,
    pub created_at: String,
}

// ---- Streams ----

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Rendition {
    pub name: String,
    pub codec: String,
    pub frame_us: u32,
    pub bitrate: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mesh_stream_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Stream {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub cloud_id: Option<String>,
    pub mesh_stream_id: Option<String>,
    pub codec: String,
    pub frame_us: u32,
    pub bitrate: u32,
    pub channels: u8,
    pub status: String,
    #[serde(default)]
    pub renditions: Vec<Rendition>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub listeners: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hosted_region: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub distribution_edges: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub distribution_regions: Option<Vec<String>>,
    pub started_at: Option<String>,
    pub ended_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StreamCreateRequest {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cloud_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cloud: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub regions: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codec: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frame_us: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bitrate: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub channels: Option<u8>,
    /// Specific edge node names to distribute this stream to (e.g. `["lon-edge-1", "tok-edge-1"]`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub distribution_edges: Option<Vec<String>>,
    /// Specific Wavey regions to distribute this stream to (e.g. `["gb-lon", "ap-northeast"]`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub distribution_regions: Option<Vec<String>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StreamUpdateRequest {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cloud_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cloud: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub regions: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bitrate: Option<u32>,
    /// Update edge node allowlist; pass `Some(vec![])` to distribute to all ready edges.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub distribution_edges: Option<Vec<String>>,
    /// Update region allowlist; pass `Some(vec![])` to distribute to all active regions.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub distribution_regions: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StreamListenersResponse {
    pub stream_id: String,
    pub total: u64,
    #[serde(default)]
    pub by_region: Vec<serde_json::Value>,
    #[serde(default)]
    pub by_lane: Vec<serde_json::Value>,
    #[serde(default)]
    pub items: Vec<serde_json::Value>,
    pub next: Option<String>,
}

// ---- Clouds ----

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Cloud {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub kind: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hourly_usd: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub topology: Option<serde_json::Value>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Job {
    pub id: String,
    pub kind: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudJobResponse {
    pub cloud: Cloud,
    pub job: Job,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScaleTarget {
    pub region: String,
    pub edges: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudNode {
    pub name: String,
    pub role: String,
    pub region: String,
    pub site: Option<String>,
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub public_host: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub listeners: Option<u64>,
}

// ---- Webhooks ----

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebhookEndpoint {
    pub id: String,
    pub url: String,
    pub events: Vec<String>,
    pub api_key_id: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebhookCreateRequest {
    pub url: String,
    pub events: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_key_id: Option<String>,
}

// ---- Media Sessions (/v1/listen, /v1/listen/stats, /v1/publish) ----

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ClientInfo {
    pub sdk: String,
    pub version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ListenRequest {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lane: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stream: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client: Option<ClientInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exclude_edges: Option<Vec<String>>,
    /// Optional allowlist of specific edge node names to play from (intersected with stream distribution edges).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edges: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub region: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebTransportLane {
    pub url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cert_hashes: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub aep1_session_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HlsLane {
    pub url: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ListenEdgeLanes {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wt: Option<WebTransportLane>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hls: Option<HlsLane>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ListenEdge {
    pub node: String,
    pub region: String,
    pub site: String,
    pub distance_km: Option<f64>,
    pub load: f64,
    pub lanes: ListenEdgeLanes,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ListenStreamInfo {
    pub id: String,
    pub name: String,
    pub codec: String,
    pub frame_us: u32,
    pub bitrate: u32,
    pub channels: u8,
    pub sample_rate: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ListenResponse {
    pub session_id: String,
    pub stream: ListenStreamInfo,
    pub edges: Vec<ListenEdge>,
    pub stats_url: String,
    pub stats_key: String,
    pub stats_interval_s: u32,
    pub ttl_s: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server_time_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edge_ticket: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ListenStatsRequest {
    pub session_id: String,
    pub stats_key: String,
    pub samples: Vec<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ListenStatsMove {
    pub reason: String,
    pub edges: Vec<ListenEdge>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ListenStatsResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub move_to: Option<ListenStatsMove>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PublishRequest {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stream: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codec: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_ip: Option<String>,
    /// Specific edge node names to distribute this stream to (e.g. `["lon-edge-1", "tok-edge-1"]`). Pass `Some(vec![])` to reset to all edges.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edges: Option<Vec<String>>,
    /// Specific Wavey regions to distribute this stream to (e.g. `["gb-lon", "ap-northeast"]`). Pass `Some(vec![])` to reset to all regions.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub regions: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client: Option<ClientInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IngestTarget {
    pub host: String,
    pub port: u16,
    pub proto: String,
    pub role: String,
    pub region: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PublishResponse {
    pub stream: ListenStreamInfo,
    pub mesh_stream_id: String,
    pub ingest: Vec<IngestTarget>,
    pub epoch_samples: u32,
    pub codec: String,
    pub admitted: String,
    pub ready: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after_s: Option<u32>,
    pub expires_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub distribution_edges: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub distribution_regions: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edge_ticket: Option<String>,
}
