package wavey

import (
	"crypto/subtle"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"
)

// WebhookEvents are the event names Wavey sends.
var WebhookEvents = []string{
	"stream_started", "stream_ended", "listener_joined", "listener_left",
	"cloud_deployed", "cloud_down", "scale_up", "scale_down",
	"upgrade_started", "upgrade_finished", "node_unhealthy", "alert",
}

// WebhookContentType is the Content-Type of deliveries.
const WebhookContentType = "application/webhook+json"

// WebhookTokenTTL is how long a delivery's JWT is valid after signing.
const WebhookTokenTTL = 5 * time.Minute

// WebhookStreamInfo is the stream an event is about.
type WebhookStreamInfo struct {
	ID           string  `json:"id"`
	Name         string  `json:"name"`
	MeshStreamID *string `json:"mesh_stream_id"`
	Status       string  `json:"status"`
	Listeners    *int    `json:"listeners,omitempty"`
}

// WebhookCloudInfo is the cloud an event is about.
type WebhookCloudInfo struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Kind      string   `json:"kind"`
	Status    string   `json:"status"`
	HourlyUSD *float64 `json:"hourly_usd,omitempty"`
}

// WebhookListenerInfo is the listener of listener_joined / listener_left.
type WebhookListenerInfo struct {
	SessionID  string   `json:"session_id"`
	Identity   string   `json:"identity,omitempty"`
	Region     string   `json:"region"`
	Edge       string   `json:"edge"`
	Lane       string   `json:"lane"`
	DurationS  *float64 `json:"duration_s,omitempty"`
	SampleRate *int     `json:"sample_rate,omitempty"`
}

// WebhookScaleInfo describes scale_up / scale_down.
type WebhookScaleInfo struct {
	Region    string `json:"region"`
	FromEdges int    `json:"from_edges"`
	ToEdges   int    `json:"to_edges"`
	Reason    string `json:"reason"`
	JobID     string `json:"job_id"`
}

// WebhookUpgradeInfo describes upgrade_started / upgrade_finished.
type WebhookUpgradeInfo struct {
	JobID string `json:"job_id"`
	Kit   string `json:"kit"`
	Tier  string `json:"tier"`
	OK    *bool  `json:"ok,omitempty"`
}

// WebhookNodeInfo describes node_unhealthy.
type WebhookNodeInfo struct {
	Name   string `json:"name"`
	Role   string `json:"role"`
	Region string `json:"region"`
	State  string `json:"state"`
}

// WebhookAlertInfo describes alert.
type WebhookAlertInfo struct {
	Severity string `json:"severity"`
	Code     string `json:"code"`
	Message  string `json:"message"`
	Node     string `json:"node,omitempty"`
}

// WebhookEvent is one delivery's body.
type WebhookEvent struct {
	// ID is the same on every retry of a delivery.
	ID        string               `json:"id"`
	Event     string               `json:"event"`
	CreatedAt string               `json:"created_at"`
	ProjectID string               `json:"project_id"`
	Stream    *WebhookStreamInfo   `json:"stream,omitempty"`
	Cloud     *WebhookCloudInfo    `json:"cloud,omitempty"`
	Listener  *WebhookListenerInfo `json:"listener,omitempty"`
	Scale     *WebhookScaleInfo    `json:"scale,omitempty"`
	Upgrade   *WebhookUpgradeInfo  `json:"upgrade,omitempty"`
	Node      *WebhookNodeInfo     `json:"node,omitempty"`
	Alert     *WebhookAlertInfo    `json:"alert,omitempty"`
	// Raw is the verified body, for fields this version does not know.
	Raw json.RawMessage `json:"-"`
}

type webhookClaims struct {
	Iss    string `json:"iss"`
	SHA256 string `json:"sha256"`
	Iat    int64  `json:"iat"`
	Nbf    int64  `json:"nbf"`
	Exp    int64  `json:"exp"`
}

// SignWebhookBody returns the Authorization value (a bare JWT) for a body, as
// Wavey signs deliveries. Useful to test a receiver. A zero now means time.Now().
func SignWebhookBody(body []byte, keyID, secret string, now time.Time) (string, error) {
	if !IsAPIKeyID(keyID) {
		return "", jwtErr(ErrCodeInvalidClaims, "keyId must be an API key id")
	}
	if now.IsZero() {
		now = time.Now()
	}
	n := now.Unix()
	return SignJWT(webhookClaims{Iss: keyID, SHA256: sha256Base64(body), Iat: n, Nbf: n, Exp: n + int64(WebhookTokenTTL/time.Second)}, secret, keyID)
}

// VerifyWebhook checks a delivery (signature, expiry, body hash) and parses
// the event. Pass the raw body bytes, never re-serialised JSON.
func VerifyWebhook(rawBody []byte, authorization string, lookup SecretLookup, opts VerifyOptions) (*WebhookEvent, error) {
	if authorization == "" {
		return nil, jwtErr(ErrCodeMalformed, "missing Authorization header")
	}
	token := BearerToken(authorization)
	if token == "" {
		token = strings.TrimSpace(authorization)
	}
	_, payload, err := DecodeJWT(token)
	if err != nil {
		return nil, err
	}
	iss, _ := payload["iss"].(string)
	if !IsAPIKeyID(iss) {
		return nil, jwtErr(ErrCodeInvalidClaims, "iss must be an API key id")
	}
	secret := lookup(iss)
	if secret == "" {
		return nil, jwtErr(ErrCodeUnknownKey, "unknown or revoked key %s", iss)
	}
	opts.AllowMissingExp = false
	verified, err := VerifyJWT(token, secret, opts)
	if err != nil {
		return nil, err
	}
	claimed, ok := verified["sha256"].(string)
	if !ok {
		return nil, jwtErr(ErrCodeInvalidClaims, "missing sha256 claim")
	}
	if subtle.ConstantTimeCompare([]byte(claimed), []byte(sha256Base64(rawBody))) != 1 {
		return nil, jwtErr(ErrCodeInvalidClaims, "body hash does not match sha256 claim")
	}
	var ev WebhookEvent
	if err := json.Unmarshal(rawBody, &ev); err != nil {
		return nil, jwtErr(ErrCodeMalformed, "body is not a Wavey webhook event")
	}
	if ev.ID == "" || !slices.Contains(WebhookEvents, ev.Event) {
		return nil, jwtErr(ErrCodeMalformed, "body is not a Wavey webhook event")
	}
	ev.Raw = append(json.RawMessage(nil), rawBody...)
	return &ev, nil
}

// WebhookReceiver checks webhook deliveries from Wavey.
type WebhookReceiver struct{ lookup SecretLookup }

// NewWebhookReceiver checks deliveries signed with one key; empty arguments
// fall back to WAVEY_API_KEY and WAVEY_API_SECRET.
func NewWebhookReceiver(apiKey, apiSecret string) *WebhookReceiver {
	return &WebhookReceiver{lookup: SingleKey(firstNonEmpty(apiKey, env(EnvAPIKey)), firstNonEmpty(apiSecret, env(EnvAPISecret)))}
}

// NewWebhookReceiverWithLookup checks deliveries that several keys may sign.
func NewWebhookReceiverWithLookup(lookup SecretLookup) *WebhookReceiver {
	return &WebhookReceiver{lookup: lookup}
}

// Receive verifies a delivery and returns its event. Errors are *JwtError:
// bad_signature, expired, unknown_key, invalid_claims (body changed), malformed.
func (r *WebhookReceiver) Receive(body []byte, authHeader string) (*WebhookEvent, error) {
	return VerifyWebhook(body, authHeader, r.lookup, VerifyOptions{})
}

// ReceiveAt is Receive at a given time (tests).
func (r *WebhookReceiver) ReceiveAt(body []byte, authHeader string, now time.Time) (*WebhookEvent, error) {
	return VerifyWebhook(body, authHeader, r.lookup, VerifyOptions{Now: now})
}

// ReceiveRequest reads and verifies an *http.Request's body (at most 1 MiB).
func (r *WebhookReceiver) ReceiveRequest(req *http.Request) (*WebhookEvent, error) {
	body, err := io.ReadAll(io.LimitReader(req.Body, 1<<20))
	if err != nil {
		return nil, jwtErr(ErrCodeMalformed, "reading body: %s", err.Error())
	}
	return r.Receive(body, req.Header.Get("Authorization"))
}
