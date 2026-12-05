# Wavey SDK (`wavey-sdk`)

Official public SDKs for **[Wavey](https://wavey.io)** — ultra-low-latency global media distribution powered by **Needletail**.

One repository covering **Rust (native + browser-runnable WebAssembly)**, **Go**, **Node.js / TypeScript**, and **Browser JavaScript**.

## Languages & Packages

| Language / Runtime | Path | Package / Module | What it does |
| :--- | :--- | :--- | :--- |
| **Rust (Native)** | [`rust/crates/wavey-sdk`](rust/crates/wavey-sdk) | `wavey-sdk` | HS256 access tokens, webhook verification, AEP1 datagrams (CRC-32), async Wavey Cloud API client |
| **Rust → Browser WASM** | [`rust/crates/wavey-wasm`](rust/crates/wavey-wasm) | `wavey-wasm` | Browser-runnable WebAssembly ES module + `.d.ts` bindings (`WaveyClient`, `AccessToken`, `TokenVerifier`, `WebhookReceiver`, AEP1 parser/encoder) + interactive browser playground |
| **Go** | [`go/`](go) | `github.com/wavey-ai/wavey-sdk/go` | Stdlib-only server SDK: `AccessToken`, `TokenVerifier`, `WaveyAPI` (`Streams`, `Clouds`, `Projects`, `Usage`, `Webhooks`), `WebhookReceiver` |
| **Node.js / Workers / Deno / Bun** | [`js/packages/server`](js/packages/server) | `@wavey/server-sdk` | Zero-dep WebCrypto server SDK: `AccessToken`, `StreamClient`, `CloudClient`, `UsageClient`, `WebhookClient`, `WebhookReceiver` |
| **Browser JavaScript** | [`js/packages/listener`](js/packages/listener) | `@wavey/listener` | Web listener SDK: WebTransport + AEP1 datagrams, LL-HLS fallback, AudioWorklet adaptive playout, Opus WASM / WebCodecs / FLAC / PCM, ESM + IIFE bundles |
| **Node.js Publisher** | [`js/packages/publisher`](js/packages/publisher) | `@wavey/publisher` | Stream publishing over AEP1 UDP with admission renewal & supervision |
| **Shared Wire Protocol** | [`js/packages/protocol`](js/packages/protocol) | `@wavey/protocol` | Shared TypeScript contract: endpoints, JWTs, webhook signing, telemetry, regions |

---

## Quickstarts

### 1. Rust (Native)

```rust
use wavey_sdk::{AccessToken, WaveyApi, types::StreamCreateRequest};

let token = AccessToken::new("", "") // reads WAVEY_API_KEY & WAVEY_API_SECRET
    .identity("listener-42")
    .ttl_secs(3600)
    .grant_listen("main")
    .to_jwt()?;

let api = WaveyApi::new("", "", ""); // reads WAVEY_URL, WAVEY_API_KEY, WAVEY_API_SECRET
let stream = api.create_stream(&StreamCreateRequest {
    name: "main".into(),
    codec: Some("opus-custom".into()),
    ..Default::default()
}, None).await?;
```

### 2. Rust SDK in the Browser (WebAssembly)

Build the WebAssembly bundle (`pkg/web`, `pkg/bundler`, `pkg/nodejs`):

```sh
cd rust && ./scripts/build-wasm.sh
```

Run directly in any modern browser (`<script type="module">`):

```js
import init, { WaveyClient, parseAep1Datagram, listRegions } from './rust/crates/wavey-wasm/pkg/web/wavey_wasm.js';

await init();
const client = new WaveyClient('https://api.wavey.io');
console.log(await client.healthz());
console.log(listRegions());

// Start a listener session using a token minted by your server
const session = await client.listen(listenerToken, { lane: 'auto' });
```

See [`rust/crates/wavey-wasm/demo/index.html`](rust/crates/wavey-wasm/demo/index.html) for the interactive browser playground.

### 3. Go

```sh
go get github.com/wavey-ai/wavey-sdk/go
```

```go
package main

import (
	"context"
	"time"

	wavey "github.com/wavey-ai/wavey-sdk/go"
)

func main() {
	token, _ := wavey.NewAccessToken("", "").
		SetIdentity("listener-42").
		SetTTL(time.Hour).
		AddGrant(wavey.Grant{Stream: "main", Listen: wavey.Bool(true)}).
		ToJWT()

	api, _ := wavey.NewWaveyAPI("", "", "")
	_, _ = api.Streams.Create(context.Background(), wavey.StreamCreateRequest{
		Name:  "main",
		Codec: "opus-custom",
	})
	_ = token
}
```

### 4. Node.js / TypeScript (Server)

```ts
import { AccessToken, StreamClient, WebhookReceiver } from '@wavey/server-sdk';

const token = await new AccessToken(process.env.WAVEY_API_KEY, process.env.WAVEY_API_SECRET, {
  identity: 'listener-42',
  ttl: '1h',
})
  .addGrant({ stream: 'main', listen: true })
  .toJwt();

const streams = new StreamClient();
await streams.create('main', { codec: 'opus-custom' });
```

### 5. Browser JavaScript (Listener)

```js
import { connect } from '@wavey/listener';

const listener = await connect('https://api.wavey.io', token, { lane: 'auto' });
listener.on('stats', (s) => console.log(s.latency_ms, s.buffer_ms));
playButton.onclick = () => listener.play();
```

Or without a bundler via `<script src="wavey-listener.iife.js">` (`WaveyListener.connect(...)`).

---

## Edge Distribution Targeting

SDKs can specify **which edges and/or regions** a stream should distribute to — either when creating/updating a stream (`distribution_edges`, `distribution_regions`) or when starting a publish session (`POST /v1/publish` with `edges` / `regions`):

- **Node / TS (`@wavey/server-sdk` & `@wavey/publisher`):**
  ```ts
  await streams.create('main', {
    codec: 'opus-custom',
    distribution_edges: ['lon-edge-1', 'tok-edge-1'],
    distribution_regions: ['gb-lon', 'ap-northeast'],
  });
  // Or per publish session:
  await publish(url, publishToken, { source: 'synthetic', edges: ['lon-edge-1', 'tok-edge-1'] });
  ```
- **Rust / WASM (`wavey-sdk` & `wavey-wasm`):**
  ```rust
  api.publish(&publish_token, &PublishRequest {
      edges: Some(vec!["lon-edge-1".into(), "tok-edge-1".into()]),
      ..Default::default()
  }).await?;
  ```
- **Go (`github.com/wavey-ai/wavey-sdk/go`):**
  ```go
  res, _ := api.Media.Publish(ctx, publishToken, wavey.PublishRequest{
      Edges: []string{"lon-edge-1", "tok-edge-1"},
  })
  ```
- **Browser JS (`@wavey/listener`):**
  ```js
  const listener = await connect('https://api.wavey.io', listenerToken, { edges: ['lon-edge-1'] });
  ```

Listeners (`/v1/listen` and failover moves in `/v1/listen/stats`) are automatically restricted to the stream's configured distribution edges and regions. Pass `edges: []` / `regions: []` (or `null` on `PATCH`) to distribute to all ready edges again.

---

## Global Regions

Wavey Cloud spans **11 regions across 5 continents** (North America, South America, Europe, Asia, Oceania) with per-region power control (sleep to `$0/h` / wake) and demand autoscaling:

`us-east` (Newark) · `us-ord` (Chicago) · `us-mia` (Miami) · `us-lax` (Los Angeles) · `br-gru` (São Paulo) · `gb-lon` (London) · `nl-ams` (Amsterdam) · `ap-northeast` (Tokyo) · `ap-south` (Singapore) · `ap-west` (Mumbai) · `ap-southeast` (Sydney)

## Running Tests Locally

```sh
# Rust + Browser WASM
cd rust && cargo test --workspace && ./scripts/build-wasm.sh

# Go
cd go && go test -race ./...

# Node & Browser JS
cd js && npm install && npm run typecheck && npm run build && npm test

# 4-way cross-language interop (Rust <-> WASM <-> Go <-> Node/JS)
node scripts/interop-test.mjs
```

## License

MIT — Copyright (c) 2026 Wavey AI.
