//! Wavey webhook signing and verification.
//!
//! Each delivery is `POST <url>` with `Content-Type: application/webhook+json`
//! and `Authorization: <JWT>` (bare JWT; a `Bearer ` prefix is also tolerated).
//! The HS256 JWT carries `iss` (API key ID) and `sha256` (standard base64 SHA-256 of the raw body).

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

use crate::constants::{is_api_key_id, now_seconds, WEBHOOK_TOKEN_TTL_S};
use crate::error::{JwtError, JwtErrorCode};
use crate::jwt::{bearer_token, decode_jwt, sign_jwt, verify_jwt, VerifyJwtOptions};

/// All Wavey webhook event names.
pub const WEBHOOK_EVENTS: &[&str] = &[
    "stream_started",
    "stream_ended",
    "listener_joined",
    "listener_left",
    "cloud_deployed",
    "cloud_down",
    "scale_up",
    "scale_down",
    "upgrade_started",
    "upgrade_finished",
    "node_unhealthy",
    "alert",
];

pub fn is_webhook_event_name(name: &str) -> bool {
    WEBHOOK_EVENTS.contains(&name)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WebhookEvent {
    pub id: String,
    pub event: String,
    pub created_at: String,
    pub project_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stream: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cloud: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub listener: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scale: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upgrade: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub node: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alert: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebhookClaims {
    pub iss: String,
    pub sha256: String,
    pub iat: u64,
    pub nbf: u64,
    pub exp: u64,
}

/// Computes standard padded base64 SHA-256 of `body` (matching Wavey webhook `sha256` claim).
pub fn sha256_base64(body: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(body);
    STANDARD.encode(hasher.finalize())
}

/// Signs a raw webhook body and returns the bare `Authorization` JWT header value.
pub fn sign_webhook_body(
    raw_body: &[u8],
    key_id: &str,
    secret: &str,
    ttl_s: Option<u64>,
    now_s: Option<u64>,
) -> Result<String, JwtError> {
    if !is_api_key_id(key_id) {
        return Err(JwtError::new(
            JwtErrorCode::InvalidClaims,
            "key_id must be an API key id (WK...)",
        ));
    }
    let now = now_s.unwrap_or_else(now_seconds);
    let ttl = ttl_s.unwrap_or(WEBHOOK_TOKEN_TTL_S);
    let claims = WebhookClaims {
        iss: key_id.to_string(),
        sha256: sha256_base64(raw_body),
        iat: now,
        nbf: now,
        exp: now + ttl,
    };
    sign_jwt(&claims, secret, Some(key_id))
}

/// Verifies incoming Wavey webhook deliveries.
#[derive(Debug, Clone)]
pub struct WebhookReceiver {
    key_id: Option<String>,
    secret: String,
    opts: VerifyJwtOptions,
}

impl WebhookReceiver {
    /// Creates a receiver bound to a single API key/secret pair.
    /// Pass an empty `key_id` to accept any valid `WK...` key ID signed with `secret`.
    pub fn new(key_id: impl Into<String>, secret: impl Into<String>) -> Self {
        let kid = key_id.into();
        Self {
            key_id: if kid.is_empty() { None } else { Some(kid) },
            secret: secret.into(),
            opts: VerifyJwtOptions::default(),
        }
    }

    pub fn with_options(mut self, opts: VerifyJwtOptions) -> Self {
        self.opts = opts;
        self
    }

    /// Verifies the raw request body bytes and `Authorization` header, returning the parsed event.
    pub fn receive(
        &self,
        raw_body: &[u8],
        authorization: &str,
    ) -> Result<WebhookEvent, JwtError> {
        verify_webhook_with_lookup(
            raw_body,
            authorization,
            |iss| match &self.key_id {
                Some(expected) if expected != iss => None,
                _ => Some(self.secret.clone()),
            },
            self.opts,
        )
    }
}

/// Verifies a webhook delivery using a dynamic lookup from API key ID (`iss`) to secret.
pub fn verify_webhook_with_lookup<F>(
    raw_body: &[u8],
    authorization: &str,
    lookup: F,
    opts: VerifyJwtOptions,
) -> Result<WebhookEvent, JwtError>
where
    F: Fn(&str) -> Option<String>,
{
    let trimmed = authorization.trim();
    if trimmed.is_empty() {
        return Err(JwtError::new(
            JwtErrorCode::Malformed,
            "missing Authorization header",
        ));
    }
    let token = bearer_token(trimmed).unwrap_or(trimmed);
    let raw = decode_jwt::<serde_json::Value>(token)?;
    let iss = raw
        .payload
        .get("iss")
        .and_then(|v| v.as_str())
        .ok_or_else(|| JwtError::new(JwtErrorCode::InvalidClaims, "iss must be an API key id"))?;
    if !is_api_key_id(iss) {
        return Err(JwtError::new(
            JwtErrorCode::InvalidClaims,
            "iss must be an API key id",
        ));
    }
    let secret = lookup(iss).ok_or_else(|| {
        JwtError::new(
            JwtErrorCode::UnknownKey,
            format!("unknown or revoked key {iss}"),
        )
    })?;
    let verified = verify_jwt::<WebhookClaims>(
        token,
        &secret,
        VerifyJwtOptions {
            require_exp: true,
            ..opts
        },
    )?;

    let actual = sha256_base64(raw_body);
    let claimed_b = verified.payload.sha256.as_bytes();
    let actual_b = actual.as_bytes();
    if claimed_b.len() != actual_b.len() || !bool::from(claimed_b.ct_eq(actual_b)) {
        return Err(JwtError::new(
            JwtErrorCode::InvalidClaims,
            "body hash does not match sha256 claim",
        ));
    }

    let event: WebhookEvent = serde_json::from_slice(raw_body)
        .map_err(|_| JwtError::new(JwtErrorCode::Malformed, "body is not a Wavey webhook event"))?;
    if event.id.is_empty() || !is_webhook_event_name(&event.event) {
        return Err(JwtError::new(
            JwtErrorCode::Malformed,
            "body is not a Wavey webhook event",
        ));
    }
    Ok(event)
}
