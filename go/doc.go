// Package wavey is the Wavey server SDK for Go (wavey.io, powered by Needletail).
//
// It signs access tokens for listeners and publishers (AccessToken), checks
// them (TokenVerifier), calls the Wavey API (WaveyAPI with Streams, Projects,
// Clouds, Usage and Webhooks) and verifies webhook deliveries
// (WebhookReceiver). Standard library only.
//
// Constructors read WAVEY_URL, WAVEY_API_KEY and WAVEY_API_SECRET for any
// argument left empty; explicit arguments win.
//
//	at := wavey.NewAccessToken(apiKey, apiSecret).
//		SetIdentity("listener-42").
//		SetTTL(time.Hour).
//		AddGrant(wavey.Grant{Stream: "main", Listen: wavey.Bool(true)})
//	token, err := at.ToJWT()
package wavey

// Version of this SDK.
const Version = "0.0.0"
