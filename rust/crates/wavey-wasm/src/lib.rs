//! Browser-runnable WebAssembly bindings for [`wavey_sdk`].
//!
//! Build for web ES modules:
//! ```sh
//! cargo build --release --target wasm32-unknown-unknown -p wavey-wasm
//! wasm-bindgen --target web --out-dir crates/wavey-wasm/pkg target/wasm32-unknown-unknown/release/wavey_wasm.wasm
//! ```

use wasm_bindgen::prelude::*;
use wavey_sdk::aep1::{
    encode_source_datagram, epoch_published_unix_ms, parse_aep1, subscription_message,
    AudioPayloadKind, AudioSampleFormat, Mae1Header,
};
use wavey_sdk::types::{
    ListenRequest, ListenStatsRequest, PublishRequest, StreamCreateRequest, WebhookCreateRequest,
};
use wavey_sdk::{
    sign_webhook_body, AccessToken, TokenVerifier, VerifyJwtOptions, WaveyApi, WebhookReceiver,
    REGIONS,
};

fn to_js_err(e: impl std::fmt::Display) -> JsValue {
    js_sys::Error::new(&e.to_string()).into()
}

fn to_js_val<T: serde::Serialize>(v: &T) -> Result<JsValue, JsValue> {
    let serializer = serde_wasm_bindgen::Serializer::json_compatible();
    v.serialize(&serializer).map_err(to_js_err)
}

/// Returns the SDK version string.
#[wasm_bindgen(js_name = sdkVersion)]
pub fn sdk_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// Returns all 11 Wavey Cloud global regions across 5 continents.
#[wasm_bindgen(js_name = listRegions)]
pub fn list_regions() -> Result<JsValue, JsValue> {
    to_js_val(&REGIONS)
}

/// Fluent HS256 access token builder running in WebAssembly.
#[wasm_bindgen(js_name = AccessToken)]
pub struct WasmAccessToken {
    inner: AccessToken,
}

#[wasm_bindgen(js_class = AccessToken)]
impl WasmAccessToken {
    #[wasm_bindgen(constructor)]
    pub fn new(key_id: &str, secret: &str) -> Self {
        Self {
            inner: AccessToken::new(key_id, secret),
        }
    }

    #[wasm_bindgen(js_name = setIdentity)]
    pub fn set_identity(mut self, identity: &str) -> Self {
        self.inner = self.inner.identity(identity);
        self
    }

    #[wasm_bindgen(js_name = setName)]
    pub fn set_name(mut self, name: &str) -> Self {
        self.inner = self.inner.name(name);
        self
    }

    #[wasm_bindgen(js_name = setMetadata)]
    pub fn set_metadata(mut self, metadata: &str) -> Self {
        self.inner = self.inner.metadata(metadata);
        self
    }

    #[wasm_bindgen(js_name = setTtlSecs)]
    pub fn set_ttl_secs(mut self, ttl_s: u32) -> Self {
        self.inner = self.inner.ttl_secs(ttl_s as u64);
        self
    }

    #[wasm_bindgen(js_name = setNowSecs)]
    pub fn set_now_secs(mut self, now_s: f64) -> Self {
        self.inner = self.inner.now_secs(now_s as u64);
        self
    }

    #[wasm_bindgen(js_name = grantStream)]
    pub fn grant_stream(mut self, name: &str, listen: bool, publish: bool) -> Self {
        self.inner = self.inner.grant_stream(name, listen, publish);
        self
    }

    #[wasm_bindgen(js_name = grantAdmin)]
    pub fn grant_admin(mut self, admin: bool) -> Self {
        self.inner = self.inner.grant_admin(admin);
        self
    }

    #[wasm_bindgen(js_name = grantCloud)]
    pub fn grant_cloud(mut self, cloud_id: &str, manage: bool) -> Self {
        self.inner = self.inner.grant_cloud(cloud_id, manage);
        self
    }

    #[wasm_bindgen(js_name = toJwt)]
    pub fn to_jwt(&self) -> Result<String, JsValue> {
        self.inner.to_jwt().map_err(to_js_err)
    }
}

/// HS256 access token verifier running in WebAssembly.
#[wasm_bindgen(js_name = TokenVerifier)]
pub struct WasmTokenVerifier {
    inner: TokenVerifier,
}

#[wasm_bindgen(js_class = TokenVerifier)]
impl WasmTokenVerifier {
    #[wasm_bindgen(constructor)]
    pub fn new(key_id: &str, secret: &str) -> Self {
        Self {
            inner: TokenVerifier::new(key_id, secret),
        }
    }

    pub fn verify(&self, token: &str, now_s: Option<f64>) -> Result<JsValue, JsValue> {
        let mut verifier = self.inner.clone();
        if let Some(n) = now_s {
            verifier = verifier.with_options(VerifyJwtOptions {
                now_s: Some(n as u64),
                ..Default::default()
            });
        }
        let claims = verifier.verify(token).map_err(to_js_err)?;
        to_js_val(&claims)
    }
}

/// Signs a raw Wavey webhook body in WebAssembly, returning the bare HS256 JWT Authorization header.
#[wasm_bindgen(js_name = signWebhookBody)]
pub fn wasm_sign_webhook_body(
    raw_body: &str,
    key_id: &str,
    secret: &str,
    ttl_s: Option<u32>,
    now_s: Option<f64>,
) -> Result<String, JsValue> {
    sign_webhook_body(
        raw_body.as_bytes(),
        key_id,
        secret,
        ttl_s.map(|v| v as u64),
        now_s.map(|v| v as u64),
    )
    .map_err(to_js_err)
}

/// Verifies incoming Wavey webhook deliveries in WebAssembly.
#[wasm_bindgen(js_name = WebhookReceiver)]
pub struct WasmWebhookReceiver {
    inner: WebhookReceiver,
}

#[wasm_bindgen(js_class = WebhookReceiver)]
impl WasmWebhookReceiver {
    #[wasm_bindgen(constructor)]
    pub fn new(key_id: &str, secret: &str) -> Self {
        Self {
            inner: WebhookReceiver::new(key_id, secret),
        }
    }

    pub fn receive(
        &self,
        raw_body: &str,
        authorization: &str,
        now_s: Option<f64>,
    ) -> Result<JsValue, JsValue> {
        let mut r = self.inner.clone();
        if let Some(n) = now_s {
            r = r.with_options(VerifyJwtOptions {
                now_s: Some(n as u64),
                ..Default::default()
            });
        }
        let evt = r.receive(raw_body.as_bytes(), authorization).map_err(to_js_err)?;
        to_js_val(&evt)
    }
}

/// Parses an AEP1 audio-epoch datagram (`Uint8Array`) with optional CRC-32 verification.
#[wasm_bindgen(js_name = parseAep1Datagram)]
pub fn wasm_parse_aep1_datagram(bytes: &[u8], verify_crc: bool) -> Result<JsValue, JsValue> {
    let parsed = parse_aep1(bytes, verify_crc).map_err(to_js_err)?;
    to_js_val(&parsed)
}

/// Encodes a demo/test systematic AEP1 source datagram (`Uint8Array`) with RQD2 CRC-32.
#[wasm_bindgen(js_name = encodeAep1SourceDatagram)]
pub fn wasm_encode_aep1_source_datagram(
    session_id: &str,
    epoch_id: f64,
    pts_samples: f64,
    frame_count: u32,
    sample_rate: u32,
    channels: u16,
    payload: &[u8],
    symbol_size: usize,
    block_id: u32,
) -> Result<Vec<u8>, JsValue> {
    let shard = Mae1Header {
        payload_kind: AudioPayloadKind::Opus,
        sample_format: AudioSampleFormat::Unspecified,
        flags: 0,
        session_id: session_id.to_string(),
        config_generation: 1,
        sample_rate,
        frame_count,
        epoch_id: epoch_id as u64,
        pts_samples: pts_samples as u64,
        group_id: 1,
        group_index: 0,
        group_count: 1,
        channel_start: 0,
        channel_count: channels,
        fragment_index: 0,
        fragment_count: 1,
        source_index: 0,
        source_count: 1,
        payload_len: payload.len() as u16,
        payload_offset: 0,
        group_payload_len: payload.len() as u32,
    };
    encode_source_datagram(&shard, payload, symbol_size, block_id, Some(0), None).map_err(to_js_err)
}

/// Builds a WebTransport subscription datagram (`WAVEY-AUDIO-EPOCH/2 ...`).
#[wasm_bindgen(js_name = aep1SubscriptionMessage)]
pub fn wasm_aep1_subscription_message(session_id: Option<String>, ticket: Option<String>) -> Vec<u8> {
    subscription_message(session_id.as_deref(), ticket.as_deref())
}

/// Computes publisher wall-clock time (Unix ms) from an AEP1 session ID and PTS samples.
#[wasm_bindgen(js_name = epochPublishedUnixMs)]
pub fn wasm_epoch_published_unix_ms(
    session_id: &str,
    pts_samples: f64,
    sample_rate: u32,
) -> Option<f64> {
    epoch_published_unix_ms(session_id, pts_samples as u64, sample_rate).map(|ms| ms as f64)
}

/// Browser-runnable Wavey Cloud API client backed by `fetch()`.
#[wasm_bindgen(js_name = WaveyClient)]
pub struct WasmWaveyClient {
    api: WaveyApi,
}

#[wasm_bindgen(js_class = WaveyClient)]
impl WasmWaveyClient {
    /// Creates an anonymous client pointing at `base_url` (defaults to `https://api.wavey.io`).
    #[wasm_bindgen(constructor)]
    pub fn new(base_url: Option<String>) -> Self {
        Self {
            api: WaveyApi::anonymous(base_url.unwrap_or_default()),
        }
    }

    /// Creates a client authenticated with a Wavey API key and secret.
    #[wasm_bindgen(js_name = withApiKey)]
    pub fn with_api_key(base_url: &str, api_key: &str, api_secret: &str) -> Self {
        Self {
            api: WaveyApi::new(base_url, api_key, api_secret),
        }
    }

    /// Creates a client authenticated with a bearer token (personal token or JWT).
    #[wasm_bindgen(js_name = withBearer)]
    pub fn with_bearer(base_url: &str, token: &str) -> Self {
        Self {
            api: WaveyApi::with_bearer(base_url, token),
        }
    }

    #[wasm_bindgen(js_name = setProject)]
    pub fn set_project(self, project: &str) -> Self {
        Self {
            api: self.api.with_project(project),
        }
    }

    pub async fn healthz(&self) -> Result<JsValue, JsValue> {
        let res = self.api.healthz().await.map_err(to_js_err)?;
        to_js_val(&res)
    }

    /// Fetches the public read-only mesh snapshot from `https://status.wavey.io/api/mesh`.
    #[wasm_bindgen(js_name = publicMeshStatus)]
    pub async fn public_mesh_status(&self, status_url: Option<String>) -> Result<JsValue, JsValue> {
        let res = self
            .api
            .public_mesh_status(status_url.as_deref())
            .await
            .map_err(to_js_err)?;
        to_js_val(&res)
    }

    /// Calls `POST /v1/listen` with a listener access token to get edge URLs and an `NTL1` ticket.
    pub async fn listen(
        &self,
        listener_token: &str,
        request: Option<JsValue>,
    ) -> Result<JsValue, JsValue> {
        let req: ListenRequest = match request {
            Some(v) if !v.is_undefined() && !v.is_null() => {
                serde_wasm_bindgen::from_value(v).map_err(to_js_err)?
            }
            _ => ListenRequest::default(),
        };
        let res = self.api.listen(listener_token, &req).await.map_err(to_js_err)?;
        to_js_val(&res)
    }

    /// Sends a listener QoE stats beacon (`POST /v1/listen/stats`).
    #[wasm_bindgen(js_name = listenStats)]
    pub async fn listen_stats(&self, request: JsValue) -> Result<JsValue, JsValue> {
        let req: ListenStatsRequest = serde_wasm_bindgen::from_value(request).map_err(to_js_err)?;
        let res = self.api.listen_stats(&req).await.map_err(to_js_err)?;
        to_js_val(&res)
    }

    /// Calls `POST /v1/publish` with a publisher access token to get ingest targets.
    pub async fn publish(
        &self,
        publisher_token: &str,
        request: Option<JsValue>,
    ) -> Result<JsValue, JsValue> {
        let req: PublishRequest = match request {
            Some(v) if !v.is_undefined() && !v.is_null() => {
                serde_wasm_bindgen::from_value(v).map_err(to_js_err)?
            }
            _ => PublishRequest::default(),
        };
        let res = self
            .api
            .publish(publisher_token, &req)
            .await
            .map_err(to_js_err)?;
        to_js_val(&res)
    }

    #[wasm_bindgen(js_name = listStreams)]
    pub async fn list_streams(&self, project: Option<String>) -> Result<JsValue, JsValue> {
        let res = self
            .api
            .list_streams(project.as_deref())
            .await
            .map_err(to_js_err)?;
        to_js_val(&res)
    }

    #[wasm_bindgen(js_name = createStream)]
    pub async fn create_stream(
        &self,
        request: JsValue,
        project: Option<String>,
    ) -> Result<JsValue, JsValue> {
        let req: StreamCreateRequest =
            serde_wasm_bindgen::from_value(request).map_err(to_js_err)?;
        let res = self
            .api
            .create_stream(&req, project.as_deref())
            .await
            .map_err(to_js_err)?;
        to_js_val(&res)
    }

    #[wasm_bindgen(js_name = listClouds)]
    pub async fn list_clouds(&self, project: Option<String>) -> Result<JsValue, JsValue> {
        let res = self
            .api
            .list_clouds(project.as_deref())
            .await
            .map_err(to_js_err)?;
        to_js_val(&res)
    }

    #[wasm_bindgen(js_name = cloudNodes)]
    pub async fn cloud_nodes(
        &self,
        cloud: &str,
        project: Option<String>,
    ) -> Result<JsValue, JsValue> {
        let res = self
            .api
            .cloud_nodes(cloud, project.as_deref())
            .await
            .map_err(to_js_err)?;
        to_js_val(&res)
    }

    #[wasm_bindgen(js_name = setRegionPower)]
    pub async fn set_region_power(
        &self,
        cloud: &str,
        region: &str,
        enabled: bool,
        project: Option<String>,
    ) -> Result<JsValue, JsValue> {
        let res = self
            .api
            .set_region_power(cloud, region, enabled, project.as_deref())
            .await
            .map_err(to_js_err)?;
        to_js_val(&res)
    }

    #[wasm_bindgen(js_name = createWebhook)]
    pub async fn create_webhook(
        &self,
        request: JsValue,
        project: Option<String>,
    ) -> Result<JsValue, JsValue> {
        let req: WebhookCreateRequest =
            serde_wasm_bindgen::from_value(request).map_err(to_js_err)?;
        let res = self
            .api
            .create_webhook(&req, project.as_deref())
            .await
            .map_err(to_js_err)?;
        to_js_val(&res)
    }
}
