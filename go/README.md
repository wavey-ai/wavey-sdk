# wavey-go: the Wavey server SDK for Go

Server side of [Wavey](https://wavey.io) (powered by Needletail): sign access
tokens for listeners and publishers, call the Wavey API (streams, projects,
clouds, usage, webhooks) and verify webhook deliveries.

- Module `github.com/wavey-ai/wavey-sdk/go`, package `wavey`, Go 1.23 or later.
- Standard library only.
- Constructors read `WAVEY_URL`, `WAVEY_API_KEY` and `WAVEY_API_SECRET` for
  any argument left empty. Explicit arguments win.
- The same names as `@wavey/server-sdk`: `AccessToken`, `TokenVerifier`,
  `WaveyAPI` (`Streams`, `Projects`, `Clouds`, `Usage`, `Webhooks`),
  `WebhookReceiver`.

```sh
go get github.com/wavey-ai/wavey-sdk/go
```

## Access tokens

```go
token, err := wavey.NewAccessToken(apiKey, apiSecret).
	SetIdentity("listener-42").
	SetTTL(time.Hour).
	AddGrant(wavey.Grant{Stream: "main", Listen: wavey.Bool(true)}).
	ToJWT()
```

`Grant` has `Stream`, `Listen` (default true with a stream), `Publish`
(default false), `Admin`, `Cloud` and `Manage`. The TTL defaults to 6 hours and
is at most 24. A publisher token:

```go
wavey.NewAccessToken("", "").SetIdentity("studio-a").
	AddGrant(wavey.Grant{Stream: "main", Publish: wavey.Bool(true), Listen: wavey.Bool(false)}).
	ToJWT()
```

Tokens are HS256 JWTs with the same claims as the TypeScript and Python SDKs;
a test signs on each side and verifies on the other.

`wavey.NewTokenVerifier(apiKey, apiSecret).Verify(token)` returns `*Claims`
(with `CanListen`, `CanPublish`, `IsAdmin`) or a `*JwtError` whose `Code` is
`bad_signature`, `expired`, `not_yet_valid`, `unknown_key`, `invalid_claims`,
`malformed` or `unsupported_alg`.

## The API

```go
api, err := wavey.NewWaveyAPI("", "", "")   // from the environment
ctx := context.Background()

stream, err := api.Streams.Create(ctx, wavey.StreamCreateRequest{Name: "main", Codec: "opus-custom"})
for s, err := range wavey.All(ctx, api.Streams.ListPage) {
	if err != nil { return err }
	fmt.Println(s.Name, s.Status)
}

res, err := api.Clouds.Scale(ctx, "cld_...", "us-east", 3)
job, err := api.Clouds.WaitForJob(ctx, "cld_...", res.Job.ID, wavey.WaitOptions{
	OnProgress: func(j *wavey.Job) { log.Println(j.Status) },
})
usage, err := api.Usage.Get(ctx, &wavey.UsageQuery{From: "2026-11-01", Group: "region"})
_, err = api.Webhooks.Create(ctx, wavey.WebhookCreateRequest{URL: "https://example.com/wavey", Events: []string{"stream_started"}})
```

Each client also stands alone (`wavey.NewStreamClient(url, key, secret)`).
An API key belongs to one project, which the clients find by themselves;
`wavey.WithProject("radio")` overrides it. Other options: `WithToken` (a CLI
personal token instead of key and secret), `WithTimeout`, `WithHTTPClient`,
`WithHeaders`.

Server calls use a short-lived admin token (10 minutes) signed locally; the
secret never leaves your server. Failures are `*APIError` with `Code` (the
API's error code, or `network_error`, `timeout`, `bad_response`,
`project_required`), `Status`, `Details` and `RequestID`.

## Webhooks

```go
receiver := wavey.NewWebhookReceiver(apiKey, apiSecret)

http.HandleFunc("/wavey", func(w http.ResponseWriter, r *http.Request) {
	event, err := receiver.ReceiveRequest(r)   // reads the raw body
	if err != nil {
		http.Error(w, "bad delivery", http.StatusUnauthorized)
		return
	}
	if event.Event == "stream_started" {
		// ...
	}
})
```

`Receive(body, authHeader)` takes the raw bytes when you read the body
yourself. With several keys: `wavey.NewWebhookReceiverWithLookup(func(kid string) string { ... })`.
`wavey.SignWebhookBody` signs a body the way Wavey does, to test a receiver.

## Tests

```sh
go test ./...                              # in sdks/go
npx vitest run --project sdk-go            # cross-checks with @wavey/protocol
```
