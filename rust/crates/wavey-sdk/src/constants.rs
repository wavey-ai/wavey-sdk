//! Shared constants, limits, headers, and Wavey global regions.

use serde::{Deserialize, Serialize};

/// Default Wavey Cloud API origin.
pub const DEFAULT_API_URL: &str = "https://api.wavey.io";

/// Public read-only network status origin.
pub const DEFAULT_STATUS_URL: &str = "https://status.wavey.io";

/// Dashboard origin.
pub const DEFAULT_APP_URL: &str = "https://app.wavey.io";

/// Default access token lifetime in seconds (6 hours).
pub const TOKEN_DEFAULT_TTL_S: u64 = 6 * 3600;

/// Maximum access token lifetime in seconds (24 hours).
pub const TOKEN_MAX_TTL_S: u64 = 24 * 3600;

/// Lifetime of short-lived locally signed admin tokens used for API calls (10 minutes).
pub const ADMIN_TOKEN_TTL_S: u64 = 10 * 60;

/// Clock skew leeway for `nbf` / `exp` verification (seconds).
pub const CLOCK_LEEWAY_S: u64 = 60;

/// Default webhook JWT lifetime in seconds (5 minutes).
pub const WEBHOOK_TOKEN_TTL_S: u64 = 5 * 60;

/// Content-Type header sent on Wavey webhook deliveries.
pub const WEBHOOK_CONTENT_TYPE: &str = "application/webhook+json";

/// Request ID response header returned on every API response.
pub const HEADER_REQUEST_ID: &str = "x-request-id";

/// Maximum access token `name` claim length.
pub const MAX_NAME_LENGTH: usize = 128;

/// Maximum access token `metadata` claim length.
pub const MAX_METADATA_LENGTH: usize = 4096;

/// Environment variable names read by native constructors when explicit arguments are omitted.
pub const ENV_URL: &str = "WAVEY_URL";
pub const ENV_API_KEY: &str = "WAVEY_API_KEY";
pub const ENV_API_SECRET: &str = "WAVEY_API_SECRET";
pub const ENV_TOKEN: &str = "WAVEY_TOKEN";

/// The media sample rate every Wavey stream uses (48 kHz).
pub const SAMPLE_RATE: u32 = 48_000;

/// Metadata for a Wavey Cloud global region.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct RegionInfo {
    pub id: &'static str,
    pub city: &'static str,
    pub country: &'static str,
    pub continent: &'static str,
    pub lat: f64,
    pub lon: f64,
}

/// All 11 Wavey Cloud global regions across 5 continents (North America, South America, Europe, Asia, Oceania).
pub const REGIONS: &[RegionInfo] = &[
    RegionInfo { id: "us-east", city: "Newark", country: "US", continent: "North America", lat: 40.7357, lon: -74.1724 },
    RegionInfo { id: "us-ord", city: "Chicago", country: "US", continent: "North America", lat: 41.8781, lon: -87.6298 },
    RegionInfo { id: "us-mia", city: "Miami", country: "US", continent: "North America", lat: 25.7617, lon: -80.1918 },
    RegionInfo { id: "us-lax", city: "Los Angeles", country: "US", continent: "North America", lat: 34.0522, lon: -118.2437 },
    RegionInfo { id: "br-gru", city: "São Paulo", country: "BR", continent: "South America", lat: -23.5505, lon: -46.6333 },
    RegionInfo { id: "gb-lon", city: "London", country: "GB", continent: "Europe", lat: 51.5074, lon: -0.1278 },
    RegionInfo { id: "nl-ams", city: "Amsterdam", country: "NL", continent: "Europe", lat: 52.3676, lon: 4.9041 },
    RegionInfo { id: "ap-northeast", city: "Tokyo", country: "JP", continent: "Asia", lat: 35.6762, lon: 139.6503 },
    RegionInfo { id: "ap-south", city: "Singapore", country: "SG", continent: "Asia", lat: 1.3521, lon: 103.8198 },
    RegionInfo { id: "ap-west", city: "Mumbai", country: "IN", continent: "Asia", lat: 19.0760, lon: 72.8777 },
    RegionInfo { id: "ap-southeast", city: "Sydney", country: "AU", continent: "Oceania", lat: -33.8688, lon: 151.2093 },
];

/// Returns current Unix timestamp in seconds, working on both native targets and `wasm32`.
pub fn now_seconds() -> u64 {
    #[cfg(target_arch = "wasm32")]
    {
        (js_sys::Date::now() / 1000.0).floor().max(0.0) as u64
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        use std::time::{SystemTime, UNIX_EPOCH};
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0)
    }
}

/// Validates a Wavey API key ID (`WK` + 12 uppercase Crockford base32 symbols).
pub fn is_api_key_id(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() != 14 || &bytes[..2] != b"WK" {
        return false;
    }
    bytes[2..].iter().all(|&b| is_crockford_upper(b))
}

/// Validates an access token identity (`1..=128` printable UTF-8 chars, no ASCII control chars).
pub fn is_valid_identity(s: &str) -> bool {
    let count = s.chars().count();
    if count == 0 || count > 128 {
        return false;
    }
    s.chars().all(|c| {
        let cp = c as u32;
        cp >= 0x20 && cp != 0x7f
    })
}

fn is_crockford_upper(b: u8) -> bool {
    matches!(
        b,
        b'0'..=b'9'
            | b'A'..=b'H'
            | b'J'..=b'K'
            | b'M'..=b'N'
            | b'P'..=b'T'
            | b'V'..=b'Z'
    )
}
