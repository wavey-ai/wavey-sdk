# @wavey/server-sdk

The server side of [Wavey](https://wavey.io): mint access tokens for
listeners and publishers, manage streams and clouds, read usage, and check
webhooks. Powered by Needletail.

Runs on Node 20+, Cloudflare Workers, Deno and Bun. It uses only `fetch`
and WebCrypto; there are no dependencies beyond `@wavey/protocol`.

The shape is the familiar one for real-time media server SDKs: a
`URL` / key / secret trio, an `AccessToken` you add grants to, per-service
clients, and a `WebhookReceiver` that checks a signed `Authorization` header.
The differences are Wavey's model: a **stream** has one publisher and many
listeners (instead of a room of participants), and a **cloud** is the mesh
that carries it, in Wavey's Linode account or your own.

## Configure

```sh
export WAVEY_URL=https://api.wavey.io
export WAVEY_API_KEY=WK...
export WAVEY_API_SECRET=...      # shown once when the key is created
```

Every constructor takes these explicitly as well; explicit values win.
Workers have no process environment, so pass them from the Worker's `env`.

## Tokens for listeners and publishers

```ts
import { AccessToken } from '@wavey/server-sdk';

// in your token endpoint, after you have authenticated your user
const at = new AccessToken(process.env.WAVEY_API_KEY, process.env.WAVEY_API_SECRET, {
  identity: user.id,
  name: user.displayName,
  ttl: '1h', // seconds or "10m", "6h", "1d"; default 6 h, at most 24 h
});
at.addGrant({ stream: 'main', listen: true });
const token = await at.toJwt();
```

A publisher token needs `publish: true`; grants are closed unless named:

```ts
new AccessToken(key, secret, { identity: 'studio-a' }).addGrant({ stream: 'main', publish: true, listen: false });
```

Hand the token to `@wavey/listener` (`connect(url, token)`) or
`@wavey/publisher` (`publish(url, token, ...)`). `TokenVerifier` checks a
token you were given.

## Streams

```ts
import { StreamClient } from '@wavey/server-sdk';

const streams = new StreamClient(process.env.WAVEY_URL, key, secret);
await streams.create('main', { codec: 'opus-custom' }); // 1 ms Opus Custom
const { items } = await streams.list({ status: 'live' });
const audience = await streams.listeners('main');      // totals by region and lane
```

An API key belongs to one project, so the clients find it themselves. With
a personal token that sees several projects, pass `{ project: 'slug-or-id' }`.

## Clouds

```ts
import { CloudClient } from '@wavey/server-sdk';

const clouds = new CloudClient(); // from WAVEY_* env
const { job } = await clouds.deploy('cld_...');
await clouds.waitForJob('cld_...', job.id, { onProgress: (j) => console.log(j.status, j.progress?.step) });

await clouds.scale('cld_...', 'us-east', 3);          // edges in one region
await clouds.setAutoscale('cld_...', [{ region: 'us-east', enabled: true, scale_up_listeners_per_edge: 400,
  scale_up_cpu: 0.6, scale_down_listeners_per_edge: 100, scale_down_cpu: 0.25, cooldown_s: 300 }]);
const { cloud, live } = await clouds.status('cld_...');
for await (const line of clouds.tailLogs('cld_...')) console.log(line.line);
await clouds.teardown('cld_...', cloud.name);         // confirm with the cloud's name
```

Also: `create`, `get`, `list`, `delete`, `upgrade(cloud, kit, tier)`,
`getCapacity` / `setCapacity`, `getAutoscale`, `live`, `metrics`, `nodes`,
`events`, `logs`, `jobs`, `job`, `cancelJob`.

## Usage, projects, webhooks

```ts
import { UsageClient, WebhookClient, ProjectClient, WaveyApi } from '@wavey/server-sdk';

const usage = await new UsageClient().get({ from: '2026-11-01', group: 'region' });
// listener-minutes, publish-minutes, GB out; usage.rates.final is false while prices are placeholders

await new WebhookClient().create({ url: 'https://example.com/wavey', events: ['stream_started', 'scale_up'] });

const api = new WaveyApi(); // every client over one connection and token cache
await api.projects.listKeys();
```

## Receiving webhooks

Deliveries are `POST` with `Authorization: <JWT>` signed with your API
secret; the JWT carries the SHA-256 of the body. Pass the **raw** body.

```ts
import { WebhookReceiver } from '@wavey/server-sdk';

const receiver = new WebhookReceiver(key, secret);

// Express
app.post('/wavey', express.raw({ type: 'application/webhook+json' }), async (req, res) => {
  const event = await receiver.receive(req.body, req.get('Authorization'));
  if (event.event === 'stream_started') { /* ... */ }
  res.sendStatus(200);
});

// Workers / fetch handlers
const event = await receiver.receive(await request.text(), request.headers.get('Authorization'));
```

Events: `stream_started`, `stream_ended`, `listener_joined`, `listener_left`
(sampled for large audiences), `cloud_deployed`, `cloud_down`, `scale_up`,
`scale_down`, `upgrade_started`, `upgrade_finished`, `node_unhealthy`,
`alert`.

## Errors

API failures throw `WaveyApiError` with `code` (the API's code, or
`network_error`, `timeout`, `bad_response`, `project_required`), `status`,
`details` and `requestId`. Token and webhook checks throw `JwtError`.

## Notes

- Admin calls use a short-lived token (10 minutes) with `{"admin": true}`,
  minted locally from your key; the secret never leaves your server.
- Creating projects and API keys needs a user (dashboard or `wavey login`),
  not an API key.
