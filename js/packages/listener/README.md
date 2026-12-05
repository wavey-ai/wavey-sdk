# @wavey/listener

Play a Wavey stream in the browser. Wavey (wavey.io), powered by Needletail.

```js
import { connect } from '@wavey/listener';

// token: an access token with a listen grant, minted by your server (@wavey/server-sdk AccessToken)
const listener = await connect('https://api.wavey.io', token, { lane: 'auto' });

listener.on('state', ({ state, reason }) => console.log(state, reason)); // connecting, buffering, playing, moving, stopped, failed
listener.on('stats', (s) => console.log(s.latency_ms, s.buffer_ms, s.underruns));
listener.on('move', (m) => console.log(`moved ${m.from.node} -> ${m.to.node} (${m.reason})`));
listener.on('resync', (r) => console.log(`fell ${r.behind_ms} ms behind; skipped ${r.dropped_ms} ms to live (${r.reason})`));
listener.on('error', (e) => console.warn(e.code, e.message));

playButton.onclick = () => listener.play(); // audio needs a user gesture
stopButton.onclick = () => listener.stop();
```

Without a bundler: `<script src="wavey-listener.iife.js">` defines `WaveyListener.connect`.

## Options

| Option | Default | |
| --- | --- | --- |
| `lane` | `'auto'` | `'webtransport'`, `'hls'` or `'auto'` (WebTransport only when the page can repair loss, see `fec`) |
| `stream` | the token's grant | stream name |
| `autoPlay` | `false` | call `play()` inside `connect()` |
| `targetMs`, `minTargetMs`, `maxTargetMs` | 30, 10, 2000 | playout buffer; it adapts between min and max (raised on underruns, lowered after 30 s clean; margin unused for 15 s is trimmed) |
| `opusWasm` | none | the soundkit-opus WASM module; required for 1 ms Opus Custom streams |
| `fec` | none | factory for a RaptorQ receiver (raptor-fec `music-audio-session-wasm`) for the WebTransport lane |
| `allowUnrepairedWebTransport` | `false` | let `auto` pick WebTransport without RaptorQ (lost datagrams stay lost). If no edge sends a datagram, the listener asks for LL-HLS edges and plays those (`laneChoice` says why) |
| `hlsMode`, `hlsBatchMs` | `'auto'`, 5 | LL-HLS: Needletail tail batches or standard parts. Behind the edge, a tail request asks for every part known to exist (up to 200) |
| `resyncBehindMs` | 2000 | jump to the live edge when this far behind it (at least 2 x the playout target; 0 = never). Measured clock-free from the edge's playlist on LL-HLS, and from playback latency when the API corrected the clock. Each jump emits `resync` and adds the skipped audio to `stats.dropped_ms` (`stats.resyncs` counts them); skipped parts are not `lost_parts` |
| `resyncBufferFactor` | 3 | also trim the buffer back to the target when it holds more than this many times the target |
| `beacon` | `true` | stats beacons to the API every `stats_interval_s` |

## Codecs

| Stream codec | Decoder | Browsers |
| --- | --- | --- |
| `pcm` | built in | all with AudioWorklet |
| `opus` (standard, 2.5 ms and up) | WebCodecs AudioDecoder, or `opusWasm` | browsers with WebCodecs audio (Chromium, recent Firefox); others with `opusWasm` |
| `opus-custom` (1 ms) | `opusWasm` built from soundkit `opus-custom-1ms` | all with WebAssembly |
| `flac` | WebCodecs | Chromium |

`connect()` fails with `decoder_unavailable` when the page cannot decode the
stream, with the reason in the message.

## Build, test, demo

```sh
npm run build -w @wavey/listener      # dist/wavey-listener.mjs and dist/wavey-listener.iife.js
npm test -w @wavey/listener           # unit and end-to-end tests (Node)
node sdks/listener/scripts/serve-demo.mjs --mock   # demo + mock API/edge on http://127.0.0.1:5174/demo/
node sdks/listener/tests/browser/listen.spec.mjs    # headless Chromium check (Playwright)
```

Design notes, wire formats and known gaps: `docs/cloud/reports/listener.md`; live tuning (24 Nov): `docs/cloud/reports/listener-tuning.md`.
