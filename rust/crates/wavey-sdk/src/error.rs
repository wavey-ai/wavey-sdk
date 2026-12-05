//! Error types shared across tokens, webhooks, AEP1 datagrams, and the HTTP API client.

use serde::{Deserialize, Serialize};
use thiserror::Error;

/// Machine-readable code for JWT / access token / webhook verification errors.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JwtErrorCode {
    Malformed,
    UnsupportedAlg,
    BadSignature,
    Expired,
    NotYetValid,
    MissingExp,
    InvalidClaims,
    UnknownKey,
}

impl JwtErrorCode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Malformed => "malformed",
            Self::UnsupportedAlg => "unsupported_alg",
            Self::BadSignature => "bad_signature",
            Self::Expired => "expired",
            Self::NotYetValid => "not_yet_valid",
            Self::MissingExp => "missing_exp",
            Self::InvalidClaims => "invalid_claims",
            Self::UnknownKey => "unknown_key",
        }
    }
}

/// Failure while constructing, signing, or verifying a JWT, access token, or webhook delivery.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("wavey jwt error ({code:?}): {message}")]
pub struct JwtError {
    pub code: JwtErrorCode,
    pub message: String,
}

impl JwtError {
    pub fn new(code: JwtErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

/// Structured error returned by the Wavey Cloud API or HTTP transport.
#[derive(Debug, Clone, Error)]
#[error("wavey api error ({code}, status {status}): {message}")]
pub struct ApiError {
    pub code: String,
    pub message: String,
    pub status: u16,
    pub details: Option<serde_json::Value>,
    pub request_id: Option<String>,
}

impl ApiError {
    pub fn new(code: impl Into<String>, message: impl Into<String>, status: u16) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            status,
            details: None,
            request_id: None,
        }
    }

    /// True when the API replied with a 404 "no route" (unknown endpoint) rather than a missing resource.
    pub fn is_no_route(&self) -> bool {
        if self.status != 404 {
            return false;
        }
        if let Some(reason) = self
            .details
            .as_ref()
            .and_then(|d| d.get("reason"))
            .and_then(|v| v.as_str())
        {
            if reason == "no_route" {
                return true;
            }
        }
        self.code == "not_found" && self.message.starts_with("no route for ")
    }
}

/// Failure while parsing or encoding an AEP1 audio-epoch datagram.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("wavey aep1 error: {0}")]
pub struct Aep1Error(pub String);

/// Unified SDK error enum.
#[derive(Debug, Error)]
pub enum WaveyError {
    #[error(transparent)]
    Jwt(#[from] JwtError),
    #[error(transparent)]
    Api(#[from] ApiError),
    #[error(transparent)]
    Aep1(#[from] Aep1Error),
    #[error("configuration error: {0}")]
    Config(String),
}
