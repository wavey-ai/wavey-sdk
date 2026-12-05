//! Minimal RFC 7519 HS256 JWT signing and constant-time verification.
//!
//! Only `HS256` is accepted; `alg: none` and any other algorithm are rejected before any key is touched.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use hmac::{Hmac, Mac};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::Sha256;
use subtle::ConstantTimeEq;

use crate::constants::{now_seconds, CLOCK_LEEWAY_S};
use crate::error::{JwtError, JwtErrorCode};

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct JwtHeader {
    pub alg: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub typ: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kid: Option<String>,
}

#[derive(Debug, Clone)]
pub struct DecodedJwt<T> {
    pub header: JwtHeader,
    pub payload: T,
}

#[derive(Debug, Clone, Copy)]
pub struct VerifyJwtOptions {
    /// Override current Unix time in seconds (for deterministic tests).
    pub now_s: Option<u64>,
    /// Allowed clock skew in seconds (default 60).
    pub leeway_s: u64,
    /// Reject tokens missing `exp` (default true).
    pub require_exp: bool,
}

impl Default for VerifyJwtOptions {
    fn default() -> Self {
        Self {
            now_s: None,
            leeway_s: CLOCK_LEEWAY_S,
            require_exp: true,
        }
    }
}

/// Signs `payload` as an HS256 JWT using the UTF-8 bytes of `secret`.
pub fn sign_jwt<T: Serialize>(
    payload: &T,
    secret: &str,
    kid: Option<&str>,
) -> Result<String, JwtError> {
    if secret.is_empty() {
        return Err(JwtError::new(
            JwtErrorCode::InvalidClaims,
            "JWT secret must be a non-empty string",
        ));
    }
    let header = JwtHeader {
        alg: "HS256".to_string(),
        typ: Some("JWT".to_string()),
        kid: kid.map(ToOwned::to_owned),
    };
    let h_json = serde_json::to_vec(&header)
        .map_err(|e| JwtError::new(JwtErrorCode::InvalidClaims, e.to_string()))?;
    let p_json = serde_json::to_vec(payload)
        .map_err(|e| JwtError::new(JwtErrorCode::InvalidClaims, e.to_string()))?;

    let signing_input = format!(
        "{}.{}",
        URL_SAFE_NO_PAD.encode(h_json),
        URL_SAFE_NO_PAD.encode(p_json)
    );
    let sig = hmac_sha256(secret.as_bytes(), signing_input.as_bytes());
    Ok(format!("{}.{}", signing_input, URL_SAFE_NO_PAD.encode(sig)))
}

/// Splits and decodes a JWT without checking its signature.
/// Rejects malformed tokens and any algorithm other than `HS256`.
pub fn decode_jwt<T: DeserializeOwned>(token: &str) -> Result<DecodedJwt<T>, JwtError> {
    let (h_b64, p_b64, _) = split_jwt(token)?;
    let h_bytes = URL_SAFE_NO_PAD
        .decode(h_b64)
        .map_err(|_| JwtError::new(JwtErrorCode::Malformed, "header is not valid base64url"))?;
    let p_bytes = URL_SAFE_NO_PAD
        .decode(p_b64)
        .map_err(|_| JwtError::new(JwtErrorCode::Malformed, "payload is not valid base64url"))?;

    let header: JwtHeader = serde_json::from_slice(&h_bytes)
        .map_err(|_| JwtError::new(JwtErrorCode::Malformed, "header is not a JSON object"))?;
    if header.alg != "HS256" {
        return Err(JwtError::new(
            JwtErrorCode::UnsupportedAlg,
            format!("unsupported alg {}", header.alg),
        ));
    }
    let payload: T = serde_json::from_slice(&p_bytes)
        .map_err(|_| JwtError::new(JwtErrorCode::Malformed, "payload is not valid JSON"))?;
    Ok(DecodedJwt { header, payload })
}

/// Verifies HS256 signature (constant-time), `exp`, and `nbf`, returning the decoded payload.
pub fn verify_jwt<T: DeserializeOwned>(
    token: &str,
    secret: &str,
    opts: VerifyJwtOptions,
) -> Result<DecodedJwt<T>, JwtError> {
    if secret.is_empty() {
        return Err(JwtError::new(
            JwtErrorCode::InvalidClaims,
            "JWT secret must be a non-empty string",
        ));
    }
    let (h_b64, p_b64, s_b64) = split_jwt(token)?;
    let raw = decode_jwt::<serde_json::Value>(token)?;
    if !raw.payload.is_object() {
        return Err(JwtError::new(
            JwtErrorCode::Malformed,
            "token payload must be a JSON object",
        ));
    }
    let sig_bytes = URL_SAFE_NO_PAD
        .decode(s_b64)
        .map_err(|_| JwtError::new(JwtErrorCode::Malformed, "signature is not base64url"))?;
    let signing_input = format!("{}.{}", h_b64, p_b64);
    let expected = hmac_sha256(secret.as_bytes(), signing_input.as_bytes());
    if sig_bytes.len() != expected.len() || !bool::from(sig_bytes.ct_eq(&expected)) {
        return Err(JwtError::new(
            JwtErrorCode::BadSignature,
            "signature does not match",
        ));
    }

    let now = opts.now_s.unwrap_or_else(now_seconds) as i64;
    let leeway = opts.leeway_s as i64;
    let obj = raw.payload.as_object().unwrap();

    match obj.get("exp") {
        None => {
            if opts.require_exp {
                return Err(JwtError::new(JwtErrorCode::MissingExp, "token has no exp"));
            }
        }
        Some(v) => {
            let exp = v.as_i64().ok_or_else(|| {
                JwtError::new(JwtErrorCode::InvalidClaims, "exp must be an integer")
            })?;
            if now - leeway >= exp {
                return Err(JwtError::new(JwtErrorCode::Expired, "token has expired"));
            }
        }
    }

    if let Some(v) = obj.get("nbf") {
        let nbf = v.as_i64().ok_or_else(|| {
            JwtError::new(JwtErrorCode::InvalidClaims, "nbf must be an integer")
        })?;
        if now + leeway < nbf {
            return Err(JwtError::new(
                JwtErrorCode::NotYetValid,
                "token is not valid yet",
            ));
        }
    }

    let payload: T = serde_json::from_value(raw.payload)
        .map_err(|e| JwtError::new(JwtErrorCode::InvalidClaims, e.to_string()))?;
    Ok(DecodedJwt {
        header: raw.header,
        payload,
    })
}

/// Extracts a Bearer token from an Authorization header value, or `None` if absent.
pub fn bearer_token(header: &str) -> Option<&str> {
    let trimmed = header.trim();
    let rest = trimmed
        .strip_prefix("Bearer ")
        .or_else(|| trimmed.strip_prefix("bearer "))
        .or_else(|| {
            if trimmed.len() >= 7 && trimmed[..6].eq_ignore_ascii_case("bearer") {
                trimmed[6..].strip_prefix(char::is_whitespace)
            } else {
                None
            }
        })?;
    let tok = rest.trim();
    if tok.is_empty() || tok.chars().any(char::is_whitespace) {
        None
    } else {
        Some(tok)
    }
}

fn split_jwt(token: &str) -> Result<(&str, &str, &str), JwtError> {
    let mut parts = token.split('.');
    let h = parts
        .next()
        .ok_or_else(|| JwtError::new(JwtErrorCode::Malformed, "token must have three parts"))?;
    let p = parts
        .next()
        .ok_or_else(|| JwtError::new(JwtErrorCode::Malformed, "token must have three parts"))?;
    let s = parts
        .next()
        .ok_or_else(|| JwtError::new(JwtErrorCode::Malformed, "token must have three parts"))?;
    if parts.next().is_some() || h.is_empty() || p.is_empty() || s.is_empty() {
        return Err(JwtError::new(
            JwtErrorCode::Malformed,
            "token must have three parts",
        ));
    }
    Ok((h, p, s))
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut mac = HmacSha256::new_from_slice(key).expect("HMAC accepts keys of any length");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}
