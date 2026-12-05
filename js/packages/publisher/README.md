# @wavey/publisher

Publish a live stream to [Wavey](https://wavey.io) from Node. Powered by
Needletail: the publisher asks the Wavey API where to send, then runs the
mesh kit's native AEP1 sender (`aep1-48k-probe send`, from av-contrib) to the
contributor's ingest over UDP with RaptorQ repair.

```ts
import { publish } from '@wavey/publisher';

const pub = await publish(process.env.WAVEY_URL!, publishToken, {
  source: 'synthetic',     // or 'file' with path, or 'stdin'
  codec: 'opus-custom',    // 'opus' | 'opus-custom' | 'flac' | 'pcm'; default: the stream's
  frameSamples: 48,        // 1 ms Opus Custom; default: what the API says for the stream
  bitrate: 256_000,        // Opus only
});
pub.on('stats', (s) => console.log(s.state, s.target, s.totals.epochs));
pub.on('log', (line) => console.error(line));
process.on('SIGINT', () => void pub.stop());
```

`publishToken` is an access token with a publish grant, made on your server:

```ts
new AccessToken(key, secret, { identity: 'studio-a' }).addGrant({ stream: 'main', publish: true }).toJwt();
```

## What it does

1. `POST /v1/publish` with the token. While the agent opens the
   contributor's firewall for your address the API answers `ready: false`;
   the publisher waits and asks again (up to `readyTimeoutMs`, 2 minutes).
2. Builds the sender's arguments: `--target` (the primary ingest),
   `--payload`, `--epoch-samples`, `--opus-bitrate`, `--channels`,
   `--group-id` (the stream's mesh id), and the source.
3. Runs the sender, restarts it when it exits (backoff 0.5 s doubling to
   30 s, reset after a 30 s run; `backoff.maxRestarts` to give up), and asks
   the API again halfway to the admission's expiry (then halfway again, so
   the API's renewal window is reached with time left for the agent to
   re-open the firewall). When the ingest moves, the sender restarts towards
   the new target, also when `durationS` is set.
   Listen for `error`: without a listener, errors go to `log` instead of
   being thrown.
4. Emits `stats` every 5 s (state, target, runs, restarts, uptime) and after
   each run with the sender's report (epochs, datagrams, wire bytes, send
   lateness). `stop()` sends SIGTERM; the sender prints its final report.

## Sources

| `source` | What is sent |
| --- | --- |
| `synthetic` | The sender's test signal: `synthetic` is `decorrelated` (default), `noise` or `sine` |
| `file` | A 48 kHz WAV (16/24/32-bit integer or 32-bit float, converted to S24LE), or raw interleaved S24LE (`.s24le`, `.raw`, `.pcm`), **looped** |
| `stdin` | Raw interleaved S24LE read to the end, then **looped** like a file |

The kit's sender has no live input yet: files and stdin are loaded and
looped. Convert other formats first, for example
`ffmpeg -i in.mp3 -ar 48000 -ac 2 -f s24le out.s24le`.

## Codecs and frames

| `codec` | Sender payload | `frameSamples` (at 48 kHz) |
| --- | --- | --- |
| `opus-custom` | `opus` | 48, 64 or 72 (1, 1.33, 1.5 ms) |
| `opus` | `opus` | 120, 240, 480 or 960 (2.5 to 20 ms) |
| `flac` | `flac` | 32 to 48000 |
| `pcm` | `pcm` | 12 to 48000 |

## The sender binary

`sender` option, else `WAVEY_AEP1_SENDER`, else
`~/wavey.ai/cloud-kit/av-contrib/target/x86_64-unknown-linux-gnu/release/aep1-48k-probe`.
The publisher fails at once when it is missing.

## Not yet

- **Browser publishing** (WebTransport to a contributor ingest) is later
  work; this package is Node only.
- **Live capture** (a device, or a live pipe) needs a sender input the kit
  does not have yet; see Sources.
- **Standby ingest**: only the primary target is used; when the API lists a
  standby contributor, sending to both for hitless failover is not done here.
- Each sender run starts a new AEP1 session (the sender's origin clock),
  including after a restart.
- `daw-test-source` (daw-nexus) is not driven by this package; it needs a
  prepared track directory and is used by the lab tools.
