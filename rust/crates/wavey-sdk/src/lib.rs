//! # wavey-sdk
//!
//! Official Rust SDK for [Wavey](https://wavey.io) (powered by Needletail).
//! Compiles and runs identically on **native Rust** and **browser WebAssembly (`wasm32-unknown-unknown`)**.
//!
//! ## Capabilities
//! - **Access tokens (`AccessToken`, `TokenVerifier`)**: mint and verify HS256 JWTs for listeners,
//!   publishers, and admins — byte-for-byte compatible with `@wavey/server-sdk` and `wavey-go`.
//! - **Webhooks (`WebhookReceiver`, `sign_webhook_body`)**: constant-time HS256 + SHA-256 verification.
//! - **AEP1 datagrams (`aep1`)**: parse and encode Needletail `AEP1` / `RQD2` / `MAE1` audio-epoch datagrams with CRC-32 checks.
//! - **Wavey Cloud API (`WaveyApi`)**: manage streams, clouds, region sleep/wake, usage, webhooks, and `/v1/listen` + `/v1/publish` sessions.

pub mod aep1;
#[cfg(feature = "http")]
pub mod client;
pub mod constants;
pub mod error;
pub mod jwt;
pub mod token;
pub mod types;
pub mod webhook;

#[cfg(feature = "http")]
pub use client::WaveyApi;
pub use constants::{RegionInfo, DEFAULT_API_URL, DEFAULT_STATUS_URL, REGIONS, SAMPLE_RATE};
pub use error::{Aep1Error, ApiError, JwtError, JwtErrorCode, WaveyError};
pub use jwt::{bearer_token, decode_jwt, sign_jwt, verify_jwt, DecodedJwt, JwtHeader, VerifyJwtOptions};
pub use token::{
    verify_access_token_with_lookup, AccessToken, AccessTokenClaims, CloudGrant, Grants,
    StreamGrant, TokenVerifier,
};
pub use webhook::{
    is_webhook_event_name, sha256_base64, sign_webhook_body, verify_webhook_with_lookup,
    WebhookClaims, WebhookEvent, WebhookReceiver, WEBHOOK_EVENTS,
};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::aep1::{
        encode_source_datagram, epoch_published_unix_ms, parse_aep1, subscription_message,
        Aep1Datagram, AudioPayloadKind, AudioSampleFormat, Mae1Header,
    };

    const TEST_KEY: &str = "WK7Q2M4C7V9A0D";
    const TEST_SECRET: &str = "super-secret-key-for-wavey-sdk-tests-0123456";

    #[test]
    fn access_token_round_trip_and_grants() {
        let now = 1_764_900_000u64;
        let jwt = AccessToken::new(TEST_KEY, TEST_SECRET)
            .identity("listener-42")
            .name("Alice")
            .metadata("{\"tier\":\"pro\"}")
            .ttl_secs(3600)
            .now_secs(now)
            .grant_listen("main")
            .to_jwt()
            .expect("sign token");

        let claims = TokenVerifier::new(TEST_KEY, TEST_SECRET)
            .with_options(VerifyJwtOptions {
                now_s: Some(now + 100),
                ..Default::default()
            })
            .verify(&jwt)
            .expect("verify token");

        assert_eq!(claims.iss, TEST_KEY);
        assert_eq!(claims.sub, "listener-42");
        assert_eq!(claims.name.as_deref(), Some("Alice"));
        assert!(claims.can_listen("main"));
        assert!(!claims.can_listen("other"));
        assert!(!claims.can_publish("main"));
        assert!(!claims.is_admin());
    }

    #[test]
    fn rejects_expired_bad_sig_and_alg_none() {
        let now = 1_764_900_000u64;
        let jwt = AccessToken::new(TEST_KEY, TEST_SECRET)
            .identity("studio-a")
            .ttl_secs(60)
            .now_secs(now)
            .grant_publish("main")
            .to_jwt()
            .unwrap();

        let err_exp = TokenVerifier::new(TEST_KEY, TEST_SECRET)
            .with_options(VerifyJwtOptions {
                now_s: Some(now + 200),
                ..Default::default()
            })
            .verify(&jwt)
            .unwrap_err();
        assert_eq!(err_exp.code, JwtErrorCode::Expired);

        let err_sig = TokenVerifier::new(TEST_KEY, "wrong-secret")
            .with_options(VerifyJwtOptions {
                now_s: Some(now + 10),
                ..Default::default()
            })
            .verify(&jwt)
            .unwrap_err();
        assert_eq!(err_sig.code, JwtErrorCode::BadSignature);

        // alg: none must be rejected before any key lookup
        let none_tok = "eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJpc3MiOiJXSzdRMk00QzdWOUQwQSJ9.sig";
        let err_alg = TokenVerifier::new(TEST_KEY, TEST_SECRET)
            .verify(none_tok)
            .unwrap_err();
        assert_eq!(err_alg.code, JwtErrorCode::UnsupportedAlg);
    }

    #[test]
    fn webhook_sign_and_verify() {
        let now = 1_764_900_000u64;
        let body = br#"{"id":"evt_01kbx3j8q2m4c7v9a0d5e6f7gh","event":"stream_started","created_at":"2026-12-05T03:00:00.000Z","project_id":"prj_01kbx3j8q2m4c7v9a0d5e6f7gh"}"#;
        let auth = sign_webhook_body(body, TEST_KEY, TEST_SECRET, Some(300), Some(now)).unwrap();

        let receiver = WebhookReceiver::new(TEST_KEY, TEST_SECRET).with_options(VerifyJwtOptions {
            now_s: Some(now + 10),
            ..Default::default()
        });
        let evt = receiver.receive(body, &auth).expect("verify bare jwt");
        assert_eq!(evt.event, "stream_started");

        // Also accepts Bearer prefix
        let evt2 = receiver
            .receive(body, &format!("Bearer {auth}"))
            .expect("verify bearer jwt");
        assert_eq!(evt2.id, evt.id);

        // Tampered body fails SHA-256 check
        let mut tampered = body.to_vec();
        tampered.push(b' ');
        let err = receiver.receive(&tampered, &auth).unwrap_err();
        assert_eq!(err.code, JwtErrorCode::InvalidClaims);
    }

    #[test]
    fn aep1_source_round_trip_and_crc() {
        let shard = Mae1Header {
            payload_kind: AudioPayloadKind::Opus,
            sample_format: AudioSampleFormat::Unspecified,
            flags: 0,
            session_id: "1764900000000000000".to_string(),
            config_generation: 1,
            sample_rate: 48_000,
            frame_count: 48,
            epoch_id: 7,
            pts_samples: 48_000,
            group_id: 1,
            group_index: 0,
            group_count: 1,
            channel_start: 0,
            channel_count: 2,
            fragment_index: 0,
            fragment_count: 1,
            source_index: 0,
            source_count: 1,
            payload_len: 4,
            payload_offset: 0,
            group_payload_len: 4,
        };
        let payload = [0xde, 0xad, 0xbe, 0xef];
        let datagram =
            encode_source_datagram(&shard, &payload, 128, 99, Some(3), Some(42)).unwrap();

        let parsed = parse_aep1(&datagram, true).expect("parse valid aep1");
        match parsed {
            Aep1Datagram::Source {
                stream_prefix,
                fec,
                esi,
                shard: s,
                payload: p,
            } => {
                assert_eq!(stream_prefix, Some(42));
                assert_eq!(fec.block_id, 99);
                assert_eq!(fec.packet_sequence, 3);
                assert_eq!(esi, 0);
                assert_eq!(s.session_id, "1764900000000000000");
                assert_eq!(p, payload);
            }
            _ => panic!("expected source datagram"),
        }

        // Flip a byte and ensure CRC-32 catches corruption
        let mut corrupted = datagram.clone();
        let last = corrupted.len() - 1;
        corrupted[last] ^= 0xff;
        assert!(parse_aep1(&corrupted, true).is_err());

        // Subscription messages
        assert_eq!(
            subscription_message(Some("12345"), Some("NTL1abc")),
            b"WAVEY-AUDIO-EPOCH/2 12345 NTL1abc"
        );
        assert_eq!(subscription_message(None, None), b"WAVEY-AUDIO-EPOCH/1");

        // Published wall clock helper
        assert_eq!(
            epoch_published_unix_ms("1764900000000000000", 48_000, 48_000),
            Some(1_764_900_001_000)
        );
    }

    #[test]
    fn global_regions_cover_all_5_linode_continents() {
        assert_eq!(REGIONS.len(), 11);
        let mut continents: Vec<&str> = REGIONS.iter().map(|r| r.continent).collect();
        continents.sort_unstable();
        continents.dedup();
        assert_eq!(continents.len(), 5);
    }
}
