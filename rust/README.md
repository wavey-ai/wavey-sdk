# Wavey Rust & WebAssembly SDK

Official Rust SDK (`wavey-sdk`) and browser-runnable WebAssembly bindings (`wavey-wasm`) for [Wavey](https://wavey.io), powered by Needletail.

## Crates

| Crate | Target | Purpose |
| :--- | :--- | :--- |
| [`wavey-sdk`](crates/wavey-sdk) | Native & `wasm32-unknown-unknown` | Access tokens (HS256 JWT), webhook verification, AEP1 audio-epoch datagrams (CRC-32), and async Wavey Cloud API client (`streams`, `clouds`, `region_power`, `projects`, `usage`, `webhooks`, `/v1/listen`, `/v1/publish`). |
| [`wavey-wasm`](crates/wavey-wasm) | Browser / Bundler / Node WASM | `wasm-bindgen` bindings exposing `WaveyClient`, `AccessToken`, `TokenVerifier`, `WebhookReceiver`, `parseAep1Datagram`, `encodeAep1SourceDatagram`, `aep1SubscriptionMessage`, and `listRegions` with TypeScript `.d.ts` definitions. |

## Native Rust quickstart

```rust
use wavey_sdk::{AccessToken, WaveyApi, types::StreamCreateRequest};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    // Sign a listener token locally (secret never leaves your server)
    let token = AccessToken::new("", "") // reads WAVEY_API_KEY / WAVEY_API_SECRET
        .identity("listener-42")
        .ttl_secs(3600)
        .grant_listen("main")
        .to_jwt()?;

    // Manage streams and clouds (reads WAVEY_URL / WAVEY_API_KEY / WAVEY_API_SECRET)
    let api = WaveyApi::new("", "", "");
    let stream = api
        .create_stream(
            &StreamCreateRequest {
                name: "main".into(),
                codec: Some("opus-custom".into()),
                ..Default::default()
            },
            None,
        )
        .await?;
    println!("Stream {} ({}) ready; listener token len={}", stream.name, stream.id, token.len());
    Ok(())
}
```

## Browser-runnable WASM

Build ES module (`pkg/web`), bundler (`pkg/bundler`), and Node.js (`pkg/nodejs`) packages:

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.121
./scripts/build-wasm.sh
```

Use directly in a browser `<script type="module">` (zero bundler required):

```js
import init, { WaveyClient, parseAep1Datagram, listRegions } from './pkg/web/wavey_wasm.js';

await init();
const client = new WaveyClient('https://api.wavey.io');
console.log(await client.healthz());
console.log(listRegions());

// Start a listener session with a token minted by your backend:
const session = await client.listen(listenerToken, { lane: 'auto' });
console.log(session.edges, session.edge_ticket);
```

Try the interactive browser playground locally:

```sh
./scripts/build-wasm.sh
python3 -m http.server 8080 --directory crates/wavey-wasm
# open http://127.0.0.1:8080/demo/
```

## Test

```sh
cargo test --workspace
cargo check --target wasm32-unknown-unknown -p wavey-sdk -p wavey-wasm
```
