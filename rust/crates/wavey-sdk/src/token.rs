//! Wavey access tokens: HS256 JWTs signed with a project's API secret.
//!
//! Interoperable byte-for-byte with `@wavey/server-sdk`, `@wavey/protocol`, and `wavey-go`.

use serde::{Deserialize, Serialize};

use crate::constants::{
    is_api_key_id, is_valid_identity, now_seconds, MAX_METADATA_LENGTH, MAX_NAME_LENGTH,
    TOKEN_DEFAULT_TTL_S, TOKEN_MAX_TTL_S,
};
use crate::error::{JwtError, JwtErrorCode};
use crate::jwt::{decode_jwt, sign_jwt, verify_jwt, VerifyJwtOptions};

/// Stream-level listen/publish permissions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StreamGrant {
    /// Stream name within the project (not the `str_...` ID), e.g. `"main"`.
    pub name: String,
    /// Defaults to `true` when omitted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub listen: Option<bool>,
    /// Defaults to `false` when omitted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub publish: Option<bool>,
}

/// Cloud-scoped read or management permission.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CloudGrant {
    /// Cloud ID (`cld_...`).
    pub id: String,
    /// Deploy, scale, upgrade, teardown, capacity, and autoscale changes. Defaults to `false`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manage: Option<bool>,
}

/// Combined token grants. At least one of `stream`, `admin: true`, or `cloud` must be set.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Grants {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stream: Option<StreamGrant>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub admin: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cloud: Option<CloudGrant>,
}

/// Claims payload inside a Wavey access token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccessTokenClaims {
    /// API key ID (`WK...`) that signed the token.
    pub iss: String,
    /// Listener, publisher, or service identity.
    pub sub: String,
    pub nbf: u64,
    pub exp: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub iat: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub jti: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<String>,
    pub grants: Grants,
}

impl AccessTokenClaims {
    /// May this token listen to `stream` (by name)?
    pub fn can_listen(&self, stream: &str) -> bool {
        self.grants
            .stream
            .as_ref()
            .is_some_and(|s| s.name == stream && s.listen != Some(false))
    }

    /// May this token publish to `stream` (by name)?
    pub fn can_publish(&self, stream: &str) -> bool {
        self.grants
            .stream
            .as_ref()
            .is_some_and(|s| s.name == stream && s.publish == Some(true))
    }

    /// Does this token carry project-wide admin privileges?
    pub fn is_admin(&self) -> bool {
        self.grants.admin == Some(true)
    }

    /// May this token view `cloud_id`?
    pub fn can_view_cloud(&self, cloud_id: &str) -> bool {
        self.is_admin()
            || self
                .grants
                .cloud
                .as_ref()
                .is_some_and(|c| c.id == cloud_id)
    }

    /// May this token mutate `cloud_id`?
    pub fn can_manage_cloud(&self, cloud_id: &str) -> bool {
        self.is_admin()
            || self
                .grants
                .cloud
                .as_ref()
                .is_some_and(|c| c.id == cloud_id && c.manage == Some(true))
    }
}

/// Fluent builder for signing Wavey HS256 access tokens.
#[derive(Debug, Clone)]
pub struct AccessToken {
    key_id: String,
    secret: String,
    identity: String,
    name: Option<String>,
    metadata: Option<String>,
    jti: Option<String>,
    ttl_s: u64,
    now_s: Option<u64>,
    grants: Grants,
}

impl AccessToken {
    /// Creates a new builder. On native targets, empty `key_id`/`secret` fall back to
    /// `WAVEY_API_KEY` and `WAVEY_API_SECRET`.
    pub fn new(key_id: impl Into<String>, secret: impl Into<String>) -> Self {
        #[allow(unused_mut)]
        let mut key_id = key_id.into();
        #[allow(unused_mut)]
        let mut secret = secret.into();
        #[cfg(not(target_arch = "wasm32"))]
        {
            if key_id.is_empty() {
                key_id = std::env::var(crate::constants::ENV_API_KEY).unwrap_or_default();
            }
            if secret.is_empty() {
                secret = std::env::var(crate::constants::ENV_API_SECRET).unwrap_or_default();
            }
        }
        Self {
            key_id,
            secret,
            identity: String::new(),
            name: None,
            metadata: None,
            jti: None,
            ttl_s: TOKEN_DEFAULT_TTL_S,
            now_s: None,
            grants: Grants::default(),
        }
    }

    pub fn identity(mut self, identity: impl Into<String>) -> Self {
        self.identity = identity.into();
        self
    }

    pub fn name(mut self, name: impl Into<String>) -> Self {
        self.name = Some(name.into());
        self
    }

    pub fn metadata(mut self, metadata: impl Into<String>) -> Self {
        self.metadata = Some(metadata.into());
        self
    }

    pub fn jti(mut self, jti: impl Into<String>) -> Self {
        self.jti = Some(jti.into());
        self
    }

    /// Sets token lifetime in seconds (`1..=86400`, default `21600` = 6 hours).
    pub fn ttl_secs(mut self, ttl_s: u64) -> Self {
        self.ttl_s = ttl_s;
        self
    }

    /// Overrides the signing clock in Unix seconds (useful for deterministic tests).
    pub fn now_secs(mut self, now_s: u64) -> Self {
        self.now_s = Some(now_s);
        self
    }

    /// Adds a stream grant (`listen` defaults to true; `publish` defaults to false).
    pub fn grant_stream(mut self, name: impl Into<String>, listen: bool, publish: bool) -> Self {
        self.grants.stream = Some(StreamGrant {
            name: name.into(),
            listen: Some(listen),
            publish: if publish { Some(true) } else { None },
        });
        self
    }

    /// Convenience for a listen-only stream grant.
    pub fn grant_listen(self, stream: impl Into<String>) -> Self {
        self.grant_stream(stream, true, false)
    }

    /// Convenience for a publish-only stream grant.
    pub fn grant_publish(self, stream: impl Into<String>) -> Self {
        self.grant_stream(stream, false, true)
    }

    /// Grants project-wide admin privileges.
    pub fn grant_admin(mut self, admin: bool) -> Self {
        self.grants.admin = Some(admin);
        self
    }

    /// Grants access to a specific cloud (`cld_...`), optionally with `manage: true`.
    pub fn grant_cloud(mut self, cloud_id: impl Into<String>, manage: bool) -> Self {
        self.grants.cloud = Some(CloudGrant {
            id: cloud_id.into(),
            manage: if manage { Some(true) } else { None },
        });
        self
    }

    /// Replaces the grants struct directly.
    pub fn grants(mut self, grants: Grants) -> Self {
        self.grants = grants;
        self
    }

    /// Validates all claims and signs the HS256 JWT.
    pub fn to_jwt(&self) -> Result<String, JwtError> {
        if self.ttl_s == 0 || self.ttl_s > TOKEN_MAX_TTL_S {
            return Err(JwtError::new(
                JwtErrorCode::InvalidClaims,
                format!("ttl_s must be in 1..={TOKEN_MAX_TTL_S}"),
            ));
        }
        let now = self.now_s.unwrap_or_else(now_seconds);
        let claims = AccessTokenClaims {
            iss: self.key_id.clone(),
            sub: self.identity.clone(),
            iat: Some(now),
            nbf: now,
            exp: now + self.ttl_s,
            jti: self.jti.clone(),
            name: self.name.clone(),
            metadata: self.metadata.clone(),
            grants: self.grants.clone(),
        };
        let problems = access_token_claim_problems(&claims);
        if !problems.is_empty() {
            return Err(JwtError::new(
                JwtErrorCode::InvalidClaims,
                problems.join("; "),
            ));
        }
        sign_jwt(&claims, &self.secret, Some(&self.key_id))
    }
}

/// Validates claim shapes; returns an empty Vec when valid.
pub fn access_token_claim_problems(c: &AccessTokenClaims) -> Vec<String> {
    let mut out = Vec::new();
    if !is_api_key_id(&c.iss) {
        out.push("iss must be an API key id (WK...)".into());
    }
    if !is_valid_identity(&c.sub) {
        out.push("sub must be an identity of 1..128 printable chars".into());
    }
    if c.exp <= c.nbf {
        out.push("exp must be after nbf".into());
    } else if c.exp - c.nbf > TOKEN_MAX_TTL_S {
        out.push(format!("lifetime must be at most {TOKEN_MAX_TTL_S} s"));
    }
    if let Some(ref name) = c.name {
        if name.chars().count() > MAX_NAME_LENGTH {
            out.push(format!("name must be at most {MAX_NAME_LENGTH} chars"));
        }
    }
    if let Some(ref meta) = c.metadata {
        if meta.chars().count() > MAX_METADATA_LENGTH {
            out.push(format!(
                "metadata must be at most {MAX_METADATA_LENGTH} chars"
            ));
        }
    }
    if let Some(ref s) = c.grants.stream {
        if s.name.is_empty() {
            out.push("grants.stream.name is required".into());
        }
    }
    if let Some(ref cl) = c.grants.cloud {
        if !cl.id.starts_with("cld_") {
            out.push("grants.cloud.id must be a cloud id".into());
        }
    }
    if c.grants.stream.is_none() && c.grants.admin != Some(true) && c.grants.cloud.is_none() {
        out.push("grants must name a stream, admin or a cloud".into());
    }
    out
}

/// Verifies Wavey access tokens against a single key/secret or a multi-key lookup function.
#[derive(Debug, Clone)]
pub struct TokenVerifier {
    key_id: Option<String>,
    secret: String,
    opts: VerifyJwtOptions,
}

impl TokenVerifier {
    /// Creates a verifier bound to one API key/secret pair.
    /// If `key_id` is empty, any valid `WK...` `iss` is verified with `secret`.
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

    /// Verifies signature, validity window, and claim shapes.
    pub fn verify(&self, token: &str) -> Result<AccessTokenClaims, JwtError> {
        verify_access_token_with_lookup(
            token,
            |iss| match &self.key_id {
                Some(expected) if expected != iss => None,
                _ => Some(self.secret.clone()),
            },
            self.opts,
        )
    }
}

/// Verifies an access token using a dynamic lookup from API key ID (`iss`) to secret.
pub fn verify_access_token_with_lookup<F>(
    token: &str,
    lookup: F,
    opts: VerifyJwtOptions,
) -> Result<AccessTokenClaims, JwtError>
where
    F: Fn(&str) -> Option<String>,
{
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
    let verified = verify_jwt::<AccessTokenClaims>(
        token,
        &secret,
        VerifyJwtOptions {
            require_exp: true,
            ..opts
        },
    )?;
    let problems = access_token_claim_problems(&verified.payload);
    if !problems.is_empty() {
        return Err(JwtError::new(
            JwtErrorCode::InvalidClaims,
            problems.join("; "),
        ));
    }
    Ok(verified.payload)
}
