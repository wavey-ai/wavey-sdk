//! Async HTTP client for the Wavey Cloud API (`api.wavey.io`).
//!
//! Compiles and runs identically on **native Rust** (via `reqwest` + `rustls`)
//! and in **web browsers / WASM** (via `reqwest` over browser `fetch()`).

use std::sync::{Arc, Mutex};

use reqwest::{Client, Method};
use serde::de::DeserializeOwned;
use serde::Serialize;

use crate::constants::{
    now_seconds, ADMIN_TOKEN_TTL_S, DEFAULT_API_URL, DEFAULT_STATUS_URL, HEADER_REQUEST_ID,
};
use crate::error::{ApiError, WaveyError};
use crate::token::AccessToken;
use crate::types::{
    ApiKey, ApiKeyCreateResponse, Cloud, CloudJobResponse, CloudNode, Deleted, DiscoQuery,
    DiscoResponse, HealthResponse, List, ListenRequest, ListenResponse, ListenStatsRequest,
    ListenStatsResponse, Project, ProjectCreateRequest, PublishRequest, PublishResponse,
    ScaleTarget, Stream, StreamCreateRequest, StreamInvite, StreamInviteCreateRequest,
    StreamInviteInspectResponse, StreamInviteRedeemResponse, StreamListenersResponse,
    StreamUpdateRequest, WebhookCreateRequest, WebhookEndpoint,
};

#[derive(Debug, Clone)]
enum Credentials {
    ApiKey { key_id: String, secret: String },
    Bearer(String),
    None,
}

#[derive(Debug, Default)]
struct CachedState {
    admin_jwt: Option<(String, u64)>,
    project_id: Option<String>,
}

/// Wavey Cloud API client covering streams, clouds, projects, usage, webhooks, and media sessions.
#[derive(Debug, Clone)]
pub struct WaveyApi {
    base_url: String,
    creds: Credentials,
    http: Client,
    cache: Arc<Mutex<CachedState>>,
}

impl WaveyApi {
    /// Creates a client using an API key and secret (signs short-lived 10-minute admin JWTs locally).
    ///
    /// On native targets, empty arguments fall back to `WAVEY_URL`, `WAVEY_API_KEY`, and `WAVEY_API_SECRET`.
    pub fn new(
        url: impl Into<String>,
        api_key: impl Into<String>,
        api_secret: impl Into<String>,
    ) -> Self {
        let mut base = url.into();
        #[allow(unused_mut)]
        let mut key_id = api_key.into();
        #[allow(unused_mut)]
        let mut secret = api_secret.into();
        #[cfg(not(target_arch = "wasm32"))]
        {
            if base.is_empty() {
                base = std::env::var(crate::constants::ENV_URL)
                    .unwrap_or_else(|_| DEFAULT_API_URL.to_string());
            }
            if key_id.is_empty() {
                key_id = std::env::var(crate::constants::ENV_API_KEY).unwrap_or_default();
            }
            if secret.is_empty() {
                secret = std::env::var(crate::constants::ENV_API_SECRET).unwrap_or_default();
            }
        }
        if base.is_empty() {
            base = DEFAULT_API_URL.to_string();
        }
        let creds = if !key_id.is_empty() && !secret.is_empty() {
            Credentials::ApiKey { key_id, secret }
        } else {
            #[cfg(not(target_arch = "wasm32"))]
            {
                if let Ok(tok) = std::env::var(crate::constants::ENV_TOKEN) {
                    if !tok.is_empty() {
                        return Self::with_bearer(base, tok);
                    }
                }
            }
            Credentials::None
        };
        Self {
            base_url: base.trim_end_matches('/').to_string(),
            creds,
            http: Client::new(),
            cache: Arc::new(Mutex::new(CachedState::default())),
        }
    }

    /// Creates a client authenticated with a personal token (`wvp_...`) or pre-minted JWT.
    pub fn with_bearer(url: impl Into<String>, token: impl Into<String>) -> Self {
        let base = url.into();
        let base = if base.is_empty() {
            DEFAULT_API_URL.to_string()
        } else {
            base
        };
        Self {
            base_url: base.trim_end_matches('/').to_string(),
            creds: Credentials::Bearer(token.into()),
            http: Client::new(),
            cache: Arc::new(Mutex::new(CachedState::default())),
        }
    }

    /// Creates an unauthenticated client (for `/healthz`, `/v1/listen`, `/v1/publish`, or public status).
    pub fn anonymous(url: impl Into<String>) -> Self {
        let base = url.into();
        let base = if base.is_empty() {
            DEFAULT_API_URL.to_string()
        } else {
            base
        };
        Self {
            base_url: base.trim_end_matches('/').to_string(),
            creds: Credentials::None,
            http: Client::new(),
            cache: Arc::new(Mutex::new(CachedState::default())),
        }
    }

    /// Pins the default project slug or ID (`prj_...`) used by project-scoped calls.
    pub fn with_project(self, project: impl Into<String>) -> Self {
        if let Ok(mut guard) = self.cache.lock() {
            guard.project_id = Some(project.into());
        }
        self
    }

    /// Returns the configured API base URL.
    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    /// `GET /healthz`
    pub async fn healthz(&self) -> Result<HealthResponse, WaveyError> {
        self.request_raw(Method::GET, "/healthz", None::<&()>, None)
            .await
    }

    /// Fetches the public read-only mesh snapshot from `https://status.wavey.io/api/mesh` (or custom URL).
    pub async fn public_mesh_status(
        &self,
        status_url: Option<&str>,
    ) -> Result<serde_json::Value, WaveyError> {
        let base = status_url.unwrap_or(DEFAULT_STATUS_URL).trim_end_matches('/');
        let url = format!("{base}/api/mesh");
        let resp = self.http.get(&url).send().await.map_err(|e| {
            WaveyError::Api(ApiError::new("network_error", e.to_string(), 0))
        })?;
        let status = resp.status().as_u16();
        let text = resp.text().await.map_err(|e| {
            WaveyError::Api(ApiError::new("network_error", e.to_string(), status))
        })?;
        if !(200..300).contains(&status) {
            return Err(WaveyError::Api(ApiError::new(
                "bad_response",
                format!("status {status}: {text}"),
                status,
            )));
        }
        serde_json::from_str(&text).map_err(|e| {
            WaveyError::Api(ApiError::new("bad_response", e.to_string(), status))
        })
    }

    // ---- Media Sessions (browser & native) ----

    /// `POST /v1/listen` using a listener access token.
    pub async fn listen(
        &self,
        listener_token: &str,
        req: &ListenRequest,
    ) -> Result<ListenResponse, WaveyError> {
        self.request_raw(Method::POST, "/v1/listen", Some(req), Some(listener_token))
            .await
    }

    /// `POST /v1/listen/stats` (no Authorization header; authenticated by `session_id` + `stats_key`).
    pub async fn listen_stats(
        &self,
        req: &ListenStatsRequest,
    ) -> Result<ListenStatsResponse, WaveyError> {
        self.request_raw(Method::POST, "/v1/listen/stats", Some(req), None)
            .await
    }

    /// `POST /v1/publish` using a publisher access token.
    pub async fn publish(
        &self,
        publisher_token: &str,
        req: &PublishRequest,
    ) -> Result<PublishResponse, WaveyError> {
        self.request_raw(Method::POST, "/v1/publish", Some(req), Some(publisher_token))
            .await
    }

    // ---- Projects ----

    pub async fn list_projects(&self) -> Result<List<Project>, WaveyError> {
        self.request_auth(Method::GET, "/v1/projects", None::<&()>)
            .await
    }

    pub async fn create_project(&self, req: &ProjectCreateRequest) -> Result<Project, WaveyError> {
        self.request_auth(Method::POST, "/v1/projects", Some(req))
            .await
    }

    pub async fn get_project(&self, project: Option<&str>) -> Result<Project, WaveyError> {
        let p = self.resolve_project(project).await?;
        self.request_auth(Method::GET, &format!("/v1/projects/{p}"), None::<&()>)
            .await
    }

    pub async fn list_api_keys(&self, project: Option<&str>) -> Result<List<ApiKey>, WaveyError> {
        let p = self.resolve_project(project).await?;
        self.request_auth(Method::GET, &format!("/v1/projects/{p}/keys"), None::<&()>)
            .await
    }

    pub async fn create_api_key(
        &self,
        name: &str,
        project: Option<&str>,
    ) -> Result<ApiKeyCreateResponse, WaveyError> {
        let p = self.resolve_project(project).await?;
        let body = serde_json::json!({ "name": name });
        self.request_auth(
            Method::POST,
            &format!("/v1/projects/{p}/keys"),
            Some(&body),
        )
        .await
    }

    // ---- Streams ----

    pub async fn list_streams(&self, project: Option<&str>) -> Result<List<Stream>, WaveyError> {
        let p = self.resolve_project(project).await?;
        self.request_auth(
            Method::GET,
            &format!("/v1/projects/{p}/streams"),
            None::<&()>,
        )
        .await
    }

    pub async fn create_stream(
        &self,
        req: &StreamCreateRequest,
        project: Option<&str>,
    ) -> Result<Stream, WaveyError> {
        let p = self.resolve_project(project).await?;
        self.request_auth(
            Method::POST,
            &format!("/v1/projects/{p}/streams"),
            Some(req),
        )
        .await
    }

    pub async fn get_stream(
        &self,
        stream: &str,
        project: Option<&str>,
    ) -> Result<Stream, WaveyError> {
        let p = self.resolve_project(project).await?;
        self.request_auth(
            Method::GET,
            &format!("/v1/projects/{p}/streams/{}", encode_seg(stream)),
            None::<&()>,
        )
        .await
    }

    pub async fn update_stream(
        &self,
        stream: &str,
        req: &StreamUpdateRequest,
        project: Option<&str>,
    ) -> Result<Stream, WaveyError> {
        let p = self.resolve_project(project).await?;
        self.request_auth(
            Method::PATCH,
            &format!("/v1/projects/{p}/streams/{}", encode_seg(stream)),
            Some(req),
        )
        .await
    }

    pub async fn delete_stream(
        &self,
        stream: &str,
        project: Option<&str>,
    ) -> Result<Deleted, WaveyError> {
        let p = self.resolve_project(project).await?;
        self.request_auth(
            Method::DELETE,
            &format!("/v1/projects/{p}/streams/{}", encode_seg(stream)),
            None::<&()>,
        )
        .await
    }

    pub async fn stream_listeners(
        &self,
        stream: &str,
        project: Option<&str>,
    ) -> Result<StreamListenersResponse, WaveyError> {
        let p = self.resolve_project(project).await?;
        self.request_auth(
            Method::GET,
            &format!("/v1/projects/{p}/streams/{}/listeners", encode_seg(stream)),
            None::<&()>,
        )
        .await
    }

    // ---- Stream Invites & Public Discovery (/v1/disco) ----

    pub async fn list_stream_invites(
        &self,
        stream: &str,
        project: Option<&str>,
    ) -> Result<List<StreamInvite>, WaveyError> {
        let p = self.resolve_project(project).await?;
        self.request_auth(
            Method::GET,
            &format!("/v1/projects/{p}/streams/{}/invites", encode_seg(stream)),
            None::<&()>,
        )
        .await
    }

    pub async fn create_stream_invite(
        &self,
        stream: &str,
        req: &StreamInviteCreateRequest,
        project: Option<&str>,
    ) -> Result<StreamInvite, WaveyError> {
        let p = self.resolve_project(project).await?;
        self.request_auth(
            Method::POST,
            &format!("/v1/projects/{p}/streams/{}/invites", encode_seg(stream)),
            Some(req),
        )
        .await
    }

    pub async fn delete_stream_invite(
        &self,
        stream: &str,
        invite: &str,
        project: Option<&str>,
    ) -> Result<Deleted, WaveyError> {
        let p = self.resolve_project(project).await?;
        self.request_auth(
            Method::DELETE,
            &format!(
                "/v1/projects/{p}/streams/{}/invites/{}",
                encode_seg(stream),
                encode_seg(invite)
            ),
            None::<&()>,
        )
        .await
    }

    /// `GET /v1/disco` — public feed discovery directory grouped by category.
    pub async fn disco(&self, query: &DiscoQuery) -> Result<DiscoResponse, WaveyError> {
        let mut qs = Vec::new();
        if let Some(ref cat) = query.category {
            qs.push(format!("category={}", encode_seg(cat)));
        }
        if let Some(ref st) = query.status {
            qs.push(format!("status={}", encode_seg(st)));
        }
        if let Some(ref q) = query.q {
            qs.push(format!("q={}", encode_seg(q)));
        }
        let path = if qs.is_empty() {
            "/v1/disco".to_string()
        } else {
            format!("/v1/disco?{}", qs.join("&"))
        };
        self.request_raw(Method::GET, &path, None::<&()>, None).await
    }

    /// `GET /v1/invites/{code}` — inspect a stream invite without consuming a use.
    pub async fn inspect_invite(
        &self,
        code: &str,
    ) -> Result<StreamInviteInspectResponse, WaveyError> {
        self.request_raw(
            Method::GET,
            &format!("/v1/invites/{}", encode_seg(code)),
            None::<&()>,
            None,
        )
        .await
    }

    /// `POST /v1/invites/{code}/redeem` — atomically consume an invite and mint an edge ticket.
    pub async fn redeem_invite(
        &self,
        code: &str,
    ) -> Result<StreamInviteRedeemResponse, WaveyError> {
        self.request_raw(
            Method::POST,
            &format!("/v1/invites/{}/redeem", encode_seg(code)),
            Some(&serde_json::json!({})),
            None,
        )
        .await
    }

    // ---- Clouds ----

    pub async fn list_clouds(&self, project: Option<&str>) -> Result<List<Cloud>, WaveyError> {
        let p = self.resolve_project(project).await?;
        self.request_auth(
            Method::GET,
            &format!("/v1/projects/{p}/clouds"),
            None::<&()>,
        )
        .await
    }

    pub async fn get_cloud(
        &self,
        cloud: &str,
        project: Option<&str>,
    ) -> Result<Cloud, WaveyError> {
        let p = self.resolve_project(project).await?;
        self.request_auth(
            Method::GET,
            &format!("/v1/projects/{p}/clouds/{}", encode_seg(cloud)),
            None::<&()>,
        )
        .await
    }

    pub async fn cloud_live(
        &self,
        cloud: &str,
        project: Option<&str>,
    ) -> Result<serde_json::Value, WaveyError> {
        let p = self.resolve_project(project).await?;
        self.request_auth(
            Method::GET,
            &format!("/v1/projects/{p}/clouds/{}/live", encode_seg(cloud)),
            None::<&()>,
        )
        .await
    }

    pub async fn cloud_nodes(
        &self,
        cloud: &str,
        project: Option<&str>,
    ) -> Result<List<CloudNode>, WaveyError> {
        let p = self.resolve_project(project).await?;
        self.request_auth(
            Method::GET,
            &format!("/v1/projects/{p}/clouds/{}/nodes", encode_seg(cloud)),
            None::<&()>,
        )
        .await
    }

    pub async fn scale_cloud(
        &self,
        cloud: &str,
        region: &str,
        edges: u32,
        project: Option<&str>,
    ) -> Result<CloudJobResponse, WaveyError> {
        let p = self.resolve_project(project).await?;
        let body = serde_json::json!({ "region": region, "edges": edges });
        self.request_auth(
            Method::POST,
            &format!("/v1/projects/{p}/clouds/{}/scale", encode_seg(cloud)),
            Some(&body),
        )
        .await
    }

    pub async fn scale_cloud_regions(
        &self,
        cloud: &str,
        targets: &[ScaleTarget],
        project: Option<&str>,
    ) -> Result<CloudJobResponse, WaveyError> {
        let p = self.resolve_project(project).await?;
        let body = serde_json::json!({ "regions": targets });
        self.request_auth(
            Method::POST,
            &format!("/v1/projects/{p}/clouds/{}/scale", encode_seg(cloud)),
            Some(&body),
        )
        .await
    }

    /// Sleeps (`enabled = false`, deleting Linodes to save cost) or wakes/adds (`enabled = true`) a region.
    pub async fn set_region_power(
        &self,
        cloud: &str,
        region: &str,
        enabled: bool,
        project: Option<&str>,
    ) -> Result<CloudJobResponse, WaveyError> {
        let p = self.resolve_project(project).await?;
        let body = serde_json::json!({ "enabled": enabled });
        self.request_auth(
            Method::POST,
            &format!(
                "/v1/projects/{p}/clouds/{}/regions/{}/power",
                encode_seg(cloud),
                encode_seg(region)
            ),
            Some(&body),
        )
        .await
    }

    // ---- Usage & Webhooks ----

    pub async fn get_usage(
        &self,
        project: Option<&str>,
    ) -> Result<serde_json::Value, WaveyError> {
        let p = self.resolve_project(project).await?;
        self.request_auth(
            Method::GET,
            &format!("/v1/projects/{p}/usage"),
            None::<&()>,
        )
        .await
    }

    pub async fn list_webhooks(
        &self,
        project: Option<&str>,
    ) -> Result<List<WebhookEndpoint>, WaveyError> {
        let p = self.resolve_project(project).await?;
        self.request_auth(
            Method::GET,
            &format!("/v1/projects/{p}/webhooks"),
            None::<&()>,
        )
        .await
    }

    pub async fn create_webhook(
        &self,
        req: &WebhookCreateRequest,
        project: Option<&str>,
    ) -> Result<WebhookEndpoint, WaveyError> {
        let p = self.resolve_project(project).await?;
        self.request_auth(
            Method::POST,
            &format!("/v1/projects/{p}/webhooks"),
            Some(req),
        )
        .await
    }

    pub async fn delete_webhook(
        &self,
        webhook: &str,
        project: Option<&str>,
    ) -> Result<Deleted, WaveyError> {
        let p = self.resolve_project(project).await?;
        self.request_auth(
            Method::DELETE,
            &format!("/v1/projects/{p}/webhooks/{}", encode_seg(webhook)),
            None::<&()>,
        )
        .await
    }

    // ---- Internals ----

    async fn resolve_project(&self, explicit: Option<&str>) -> Result<String, WaveyError> {
        if let Some(p) = explicit {
            if !p.is_empty() {
                return Ok(encode_seg(p));
            }
        }
        if let Ok(guard) = self.cache.lock() {
            if let Some(ref p) = guard.project_id {
                return Ok(encode_seg(p));
            }
        }
        let list: List<Project> = self
            .request_auth(Method::GET, "/v1/projects?limit=2", None::<&()>)
            .await?;
        match list.items.len() {
            1 => {
                let id = list.items[0].id.clone();
                if let Ok(mut guard) = self.cache.lock() {
                    guard.project_id = Some(id.clone());
                }
                Ok(encode_seg(&id))
            }
            0 => Err(WaveyError::Api(ApiError::new(
                "project_required",
                "these credentials see no project",
                0,
            ))),
            _ => Err(WaveyError::Api(ApiError::new(
                "project_required",
                "these credentials see several projects: specify a project with .with_project(...)",
                0,
            ))),
        }
    }

    fn auth_token(&self) -> Result<Option<String>, WaveyError> {
        match &self.creds {
            Credentials::None => Ok(None),
            Credentials::Bearer(tok) => Ok(Some(tok.clone())),
            Credentials::ApiKey { key_id, secret } => {
                let now = now_seconds();
                if let Ok(guard) = self.cache.lock() {
                    if let Some((ref tok, exp)) = guard.admin_jwt {
                        if now + 30 < exp {
                            return Ok(Some(tok.clone()));
                        }
                    }
                }
                let tok = AccessToken::new(key_id, secret)
                    .identity("wavey-rust-sdk")
                    .ttl_secs(ADMIN_TOKEN_TTL_S)
                    .now_secs(now)
                    .grant_admin(true)
                    .to_jwt()?;
                if let Ok(mut guard) = self.cache.lock() {
                    guard.admin_jwt = Some((tok.clone(), now + ADMIN_TOKEN_TTL_S));
                }
                Ok(Some(tok))
            }
        }
    }

    async fn request_auth<B: Serialize, R: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<&B>,
    ) -> Result<R, WaveyError> {
        let tok = self.auth_token()?;
        self.request_raw(method, path, body, tok.as_deref()).await
    }

    async fn request_raw<B: Serialize, R: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<&B>,
        bearer: Option<&str>,
    ) -> Result<R, WaveyError> {
        let url = format!("{}{}", self.base_url, path);
        let mut req = self.http.request(method, &url);
        if let Some(tok) = bearer {
            req = req.bearer_auth(tok);
        }
        if let Some(b) = body {
            req = req.json(b);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| WaveyError::Api(ApiError::new("network_error", e.to_string(), 0)))?;
        let status = resp.status().as_u16();
        let request_id = resp
            .headers()
            .get(HEADER_REQUEST_ID)
            .and_then(|v| v.to_str().ok())
            .map(ToOwned::to_owned);
        let text = resp
            .text()
            .await
            .map_err(|e| WaveyError::Api(ApiError::new("network_error", e.to_string(), status)))?;

        if !(200..300).contains(&status) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                if let Some(err) = v.get("error") {
                    let code = err
                        .get("code")
                        .and_then(|c| c.as_str())
                        .unwrap_or("api_error");
                    let message = err
                        .get("message")
                        .and_then(|m| m.as_str())
                        .unwrap_or(&text);
                    let mut api_err = ApiError::new(code, message, status);
                    api_err.details = err.get("details").cloned();
                    api_err.request_id = request_id;
                    return Err(WaveyError::Api(api_err));
                }
            }
            let mut api_err = ApiError::new("bad_response", text, status);
            api_err.request_id = request_id;
            return Err(WaveyError::Api(api_err));
        }

        serde_json::from_str(&text).map_err(|e| {
            let mut api_err = ApiError::new("bad_response", e.to_string(), status);
            api_err.request_id = request_id;
            WaveyError::Api(api_err)
        })
    }
}

fn encode_seg(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}
