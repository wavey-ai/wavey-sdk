//! Cross-language interop helper binary: reads JSON operations on stdin,
//! runs them with `wavey-sdk`, and prints JSON results on stdout.

use std::io::{self, Read};

use serde::Deserialize;
use serde_json::{json, Value};
use wavey_sdk::{
    sign_webhook_body, AccessToken, TokenVerifier, VerifyJwtOptions, WebhookReceiver,
};

#[derive(Deserialize)]
struct Op {
    op: String,
    #[serde(default)]
    key: String,
    #[serde(default)]
    secret: String,
    #[serde(default)]
    identity: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    metadata: Option<String>,
    #[serde(default)]
    ttl: Option<u64>,
    #[serde(default)]
    now: Option<u64>,
    #[serde(default)]
    stream: Option<String>,
    #[serde(default)]
    listen: Option<bool>,
    #[serde(default)]
    publish: Option<bool>,
    #[serde(default)]
    admin: Option<bool>,
    #[serde(default)]
    token: String,
    #[serde(default)]
    body: String,
    #[serde(default)]
    auth: String,
}

fn main() {
    let mut input = String::new();
    io::stdin().read_to_string(&mut input).expect("read stdin");
    let ops: Vec<Op> = serde_json::from_str(&input).expect("parse ops json");
    let mut results: Vec<Value> = Vec::with_capacity(ops.len());

    for o in ops {
        let res = match o.op.as_str() {
            "sign_token" => {
                let mut at = AccessToken::new(&o.key, &o.secret).identity(&o.identity);
                if let Some(n) = o.name {
                    at = at.name(n);
                }
                if let Some(m) = o.metadata {
                    at = at.metadata(m);
                }
                if let Some(t) = o.ttl {
                    at = at.ttl_secs(t);
                }
                if let Some(now) = o.now {
                    at = at.now_secs(now);
                }
                if let Some(stream) = o.stream {
                    at = at.grant_stream(stream, o.listen.unwrap_or(true), o.publish.unwrap_or(false));
                }
                if let Some(true) = o.admin {
                    at = at.grant_admin(true);
                }
                match at.to_jwt() {
                    Ok(tok) => json!({ "ok": true, "token": tok }),
                    Err(e) => json!({ "ok": false, "code": e.code.as_str(), "message": e.message }),
                }
            }
            "verify_token" => {
                let v = TokenVerifier::new(&o.key, &o.secret).with_options(VerifyJwtOptions {
                    now_s: o.now,
                    ..Default::default()
                });
                match v.verify(&o.token) {
                    Ok(c) => json!({ "ok": true, "claims": c }),
                    Err(e) => json!({ "ok": false, "code": e.code.as_str(), "message": e.message }),
                }
            }
            "sign_webhook" => {
                match sign_webhook_body(o.body.as_bytes(), &o.key, &o.secret, o.ttl, o.now) {
                    Ok(auth) => json!({ "ok": true, "auth": auth }),
                    Err(e) => json!({ "ok": false, "code": e.code.as_str(), "message": e.message }),
                }
            }
            "verify_webhook" => {
                let r = WebhookReceiver::new(&o.key, &o.secret).with_options(VerifyJwtOptions {
                    now_s: o.now,
                    ..Default::default()
                });
                match r.receive(o.body.as_bytes(), &o.auth) {
                    Ok(evt) => json!({ "ok": true, "event": evt }),
                    Err(e) => json!({ "ok": false, "code": e.code.as_str(), "message": e.message }),
                }
            }
            other => json!({ "ok": false, "code": "unknown_op", "message": other }),
        };
        results.push(res);
    }

    println!("{}", serde_json::to_string(&results).unwrap());
}
