package wavey

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"iter"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// AdminTokenTTL is the lifetime of the admin tokens the SDK mints for its own calls.
const AdminTokenTTL = 10 * time.Minute

// Endpoint is one API route.
type Endpoint struct {
	Method string
	Path   string
}

const (
	pProject = "/v1/projects/{project}"
	pCloud   = pProject + "/clouds/{cloud}"
)

// Endpoints are the routes this SDK calls, by the names of @wavey/protocol's
// ENDPOINTS table (a test checks that they match).
var Endpoints = map[string]Endpoint{
	"me":                {"GET", "/v1/me"},
	"whoami":            {"GET", "/v1/whoami"},
	"projectList":       {"GET", "/v1/projects"},
	"projectCreate":     {"POST", "/v1/projects"},
	"projectGet":        {"GET", pProject},
	"projectUpdate":     {"PATCH", pProject},
	"projectDelete":     {"DELETE", pProject},
	"keyList":           {"GET", pProject + "/keys"},
	"keyCreate":         {"POST", pProject + "/keys"},
	"keyDelete":         {"DELETE", pProject + "/keys/{key}"},
	"tokenCreate":       {"POST", pProject + "/tokens"},
	"streamList":        {"GET", pProject + "/streams"},
	"streamCreate":      {"POST", pProject + "/streams"},
	"streamGet":         {"GET", pProject + "/streams/{stream}"},
	"streamUpdate":      {"PATCH", pProject + "/streams/{stream}"},
	"streamDelete":      {"DELETE", pProject + "/streams/{stream}"},
	"streamListeners":   {"GET", pProject + "/streams/{stream}/listeners"},
	"streamMetrics":     {"GET", pProject + "/streams/{stream}/metrics"},
	"cloudList":         {"GET", pProject + "/clouds"},
	"cloudCreate":       {"POST", pProject + "/clouds"},
	"cloudGet":          {"GET", pCloud},
	"cloudUpdate":       {"PATCH", pCloud},
	"cloudDelete":       {"DELETE", pCloud},
	"cloudWatchdog":     {"POST", pCloud + "/watchdog"},
	"cloudDeploy":       {"POST", pCloud + "/deploy"},
	"cloudDeployCheck":  {"POST", pCloud + "/deploy/check"},
	"cloudScale":        {"POST", pCloud + "/scale"},
	"cloudRegionPower":  {"POST", pCloud + "/regions/{region}/power"},
	"cloudUpgrade":      {"POST", pCloud + "/upgrade"},
	"cloudTeardown":     {"POST", pCloud + "/teardown"},
	"capacityGet":       {"GET", pCloud + "/capacity"},
	"capacityPut":       {"PUT", pCloud + "/capacity"},
	"autoscaleGet":      {"GET", pCloud + "/autoscale"},
	"autoscalePut":      {"PUT", pCloud + "/autoscale"},
	"cloudLive":         {"GET", pCloud + "/live"},
	"cloudMetrics":      {"GET", pCloud + "/metrics"},
	"cloudNodes":        {"GET", pCloud + "/nodes"},
	"cloudEvents":       {"GET", pCloud + "/events"},
	"cloudLogs":         {"GET", pCloud + "/logs"},
	"cloudJobs":         {"GET", pCloud + "/jobs"},
	"cloudJobGet":       {"GET", pCloud + "/jobs/{job}"},
	"cloudJobCancel":    {"POST", pCloud + "/jobs/{job}/cancel"},
	"projectJobs":       {"GET", pProject + "/jobs"},
	"projectJobGet":     {"GET", pProject + "/jobs/{job}"},
	"projectEvents":     {"GET", pProject + "/events"},
	"usageGet":          {"GET", pProject + "/usage"},
	"quotaGet":          {"GET", pProject + "/quota"},
	"webhookList":       {"GET", pProject + "/webhooks"},
	"webhookCreate":     {"POST", pProject + "/webhooks"},
	"webhookDelete":     {"DELETE", pProject + "/webhooks/{webhook}"},
	"webhookTest":       {"POST", pProject + "/webhooks/{webhook}/test"},
	"webhookDeliveries": {"GET", pProject + "/webhooks/{webhook}/deliveries"},

	// Wave 8: a Linode connection's managed agent and its limit, for an API key.
	"projectLinodeConnectionAgent": {"GET", pProject + "/linode/connections/{connection}/agent"},

	// Wave 9: the mark-down of a cloud whose agent is gone.
	"cloudMarkDownInfo": {"GET", pCloud + "/mark-down"},
	"cloudMarkDown":     {"POST", pCloud + "/mark-down"},

	// Media sessions.
	"listen":  {"POST", "/v1/listen"},
	"publish": {"POST", "/v1/publish"},
}

// APIError is an error answer from the API, or a failure to reach it.
type APIError struct {
	// Code is the API's error code (not_found, invalid_body, forbidden, ...)
	// or one the SDK adds: network_error, timeout, bad_response, project_required.
	Code    string
	Message string
	// Status is the HTTP status; 0 when no answer arrived.
	Status    int
	Details   json.RawMessage
	RequestID string
}

func (e *APIError) Error() string {
	if e.Status > 0 {
		return fmt.Sprintf("wavey: %s (HTTP %d): %s", e.Code, e.Status, e.Message)
	}
	return fmt.Sprintf("wavey: %s: %s", e.Code, e.Message)
}

// IsNoRoute reports whether the error is the API's "no route" 404: a method and path the
// API does not have, as an older API answers a newer endpoint. Details.reason is "no_route"
// (wave 8), or (older APIs) the code is not_found and the message starts "no route for ".
// False for a missing resource ("project not found"), and (since wave 9) for any status but
// 404, whatever the body says.
func (e *APIError) IsNoRoute() bool {
	if e.Status != 404 {
		return false
	}
	var d struct {
		Reason string `json:"reason"`
	}
	if len(e.Details) > 0 && json.Unmarshal(e.Details, &d) == nil && d.Reason == "no_route" {
		return true
	}
	return e.Code == "not_found" && strings.HasPrefix(e.Message, "no route for ")
}

// AgentGone is why the API refused work on a cloud whose agent is gone (wave 9): "agent_revoked"
// or "no_agent", from the 409 conflict's details.reason (no job is queued for such a cloud; see
// Clouds.MarkDownInfo). "" for any other error.
func (e *APIError) AgentGone() string {
	if e.Status != 409 {
		return ""
	}
	var d struct {
		Reason string `json:"reason"`
	}
	if len(e.Details) > 0 && json.Unmarshal(e.Details, &d) == nil && (d.Reason == "agent_revoked" || d.Reason == "no_agent") {
		return d.Reason
	}
	return ""
}

// AgentGoneNextAction is what to do with a cloud whose agent is gone (wave 10), from the same
// 409's details.next_action: "mark_down" (POST details.mark_down_path), "move" (Clouds.Update
// with AgentID or LinodeConnectionID) or "support" (ask Wavey support). "" for any other error,
// and from older APIs.
func (e *APIError) AgentGoneNextAction() string {
	if e.AgentGone() == "" {
		return ""
	}
	var d struct {
		NextAction string `json:"next_action"`
	}
	if json.Unmarshal(e.Details, &d) == nil {
		return d.NextAction
	}
	return ""
}

// Query is a request's query string. Values are joined with commas when
// they are lists; keys are written in sorted order.
type Query map[string]string

func (q Query) set(k, v string) {
	if v != "" {
		q[k] = v
	}
}

func (q Query) setInt(k string, v int) {
	if v != 0 {
		q[k] = strconv.Itoa(v)
	}
}

func (q Query) setInt64(k string, v int64) {
	if v != 0 {
		q[k] = strconv.FormatInt(v, 10)
	}
}

// encodeComponent escapes like JavaScript's encodeURIComponent.
func encodeComponent(s string) string {
	e := url.QueryEscape(s)
	e = strings.ReplaceAll(e, "+", "%20")
	for _, c := range []string{"!", "'", "(", ")", "*"} {
		e = strings.ReplaceAll(e, url.QueryEscape(c), c)
	}
	return e
}

func (q Query) encode() string {
	if len(q) == 0 {
		return ""
	}
	keys := make([]string, 0, len(q))
	for k := range q {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, len(keys))
	for i, k := range keys {
		parts[i] = encodeComponent(k) + "=" + encodeComponent(q[k])
	}
	return "?" + strings.Join(parts, "&")
}

// BuildPath fills a path template such as /v1/projects/{project}; each value is escaped.
func BuildPath(template string, params map[string]string) (string, error) {
	var b strings.Builder
	rest := template
	for {
		i := strings.IndexByte(rest, '{')
		if i < 0 {
			b.WriteString(rest)
			return b.String(), nil
		}
		j := strings.IndexByte(rest[i:], '}')
		if j < 0 {
			return "", fmt.Errorf("wavey: bad path template %s", template)
		}
		name := rest[i+1 : i+j]
		v := params[name]
		if v == "" {
			return "", fmt.Errorf("wavey: missing path parameter %s for %s", name, template)
		}
		if v == "." || v == ".." {
			return "", fmt.Errorf(`wavey: bad %s: "%s"`, name, v)
		}
		b.WriteString(rest[:i])
		b.WriteString(encodeComponent(v))
		rest = rest[i+j+1:]
	}
}

// Option configures a Transport (and the clients built on it).
type Option func(*Transport)

// WithToken uses a bearer token (a CLI personal token or a pre-minted JWT) instead of key and secret.
func WithToken(token string) Option { return func(t *Transport) { t.bearer = token } }

// WithProject sets the project (id or slug). With an API key the key's own project is found by itself.
func WithProject(project string) Option { return func(t *Transport) { t.Project = project } }

// WithTimeout sets the request timeout (default 30 s).
func WithTimeout(d time.Duration) Option { return func(t *Transport) { t.timeout = d } }

// WithHTTPClient sets the HTTP client (tests, proxies).
func WithHTTPClient(c *http.Client) Option { return func(t *Transport) { t.http = c } }

// WithHeaders adds headers to every request.
func WithHeaders(h map[string]string) Option {
	return func(t *Transport) {
		for k, v := range h {
			t.headers[k] = v
		}
	}
}

// WithIdentity sets the identity in minted admin tokens (default "server-sdk").
func WithIdentity(identity string) Option { return func(t *Transport) { t.identity = identity } }

// Transport is one HTTP client for every endpoint. With an API key and
// secret it signs a short-lived admin token locally and reuses it until a
// minute before it expires; the secret never leaves your server.
type Transport struct {
	URL     string
	Project string

	apiKey, apiSecret, bearer string
	timeout                   time.Duration
	http                      *http.Client
	headers                   map[string]string
	identity                  string

	mu       sync.Mutex
	admin    string
	adminExp time.Time
}

// NewTransport makes a transport. Empty url, apiKey and apiSecret fall back
// to WAVEY_URL, WAVEY_API_KEY and WAVEY_API_SECRET (and WAVEY_TOKEN when no key is set).
func NewTransport(rawURL, apiKey, apiSecret string, opts ...Option) (*Transport, error) {
	u, err := ResolveURL(rawURL)
	if err != nil {
		return nil, err
	}
	t := &Transport{URL: u, timeout: 30 * time.Second, headers: map[string]string{}, identity: "server-sdk"}
	for _, o := range opts {
		o(t)
	}
	if t.bearer == "" {
		t.apiKey = firstNonEmpty(apiKey, env(EnvAPIKey))
		t.apiSecret = firstNonEmpty(apiSecret, env(EnvAPISecret))
		if t.apiKey == "" && t.apiSecret == "" {
			t.bearer = env(EnvToken)
		} else if t.apiKey == "" || t.apiSecret == "" {
			return nil, errors.New("wavey: both an API key and an API secret are needed")
		}
	}
	if t.http == nil {
		t.http = &http.Client{}
	}
	return t, nil
}

// APIKey is the key id when key and secret are configured, else "".
func (t *Transport) APIKey() string {
	if t.bearer != "" {
		return ""
	}
	return t.apiKey
}

// AuthKind is "keys", "bearer" or "none".
func (t *Transport) AuthKind() string {
	switch {
	case t.bearer != "":
		return "bearer"
	case t.apiKey != "":
		return "keys"
	default:
		return "none"
	}
}

func (t *Transport) authorization() (string, error) {
	switch t.AuthKind() {
	case "bearer":
		return "Bearer " + t.bearer, nil
	case "none":
		return "", nil
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	now := time.Now()
	if t.admin == "" || t.adminExp.Sub(now) < time.Minute {
		tok, err := CreateAccessToken(CreateTokenOptions{KeyID: t.apiKey, Secret: t.apiSecret, Identity: t.identity, Grants: Grants{Admin: Bool(true)}, TTL: AdminTokenTTL, Now: now})
		if err != nil {
			return "", err
		}
		t.admin, t.adminExp = tok, time.Unix(now.Unix(), 0).Add(AdminTokenTTL)
	}
	return "Bearer " + t.admin, nil
}

// Call calls one endpoint by name and decodes the JSON answer into out (when
// out is not nil). Errors are *APIError, or the context's error.
func (t *Transport) Call(ctx context.Context, name string, params map[string]string, query Query, body, out any) error {
	ep, ok := Endpoints[name]
	if !ok {
		return fmt.Errorf("wavey: unknown endpoint %s", name)
	}
	path, err := BuildPath(ep.Path, params)
	if err != nil {
		return err
	}
	path += query.encode()
	var reader io.Reader
	if body != nil {
		raw, err := marshalJSON(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(raw)
	}
	if t.timeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, t.timeout)
		defer cancel()
	}
	req, err := http.NewRequestWithContext(ctx, ep.Method, t.URL+path, reader)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "wavey-go/"+Version)
	for k, v := range t.headers {
		req.Header.Set(k, v)
	}
	auth, err := t.authorization()
	if err != nil {
		return err
	}
	if auth != "" {
		req.Header.Set("Authorization", auth)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := t.http.Do(req)
	if err != nil {
		switch {
		case errors.Is(ctx.Err(), context.DeadlineExceeded):
			return &APIError{Code: "timeout", Message: fmt.Sprintf("%s %s: no answer in time", ep.Method, path)}
		case errors.Is(ctx.Err(), context.Canceled):
			return ctx.Err()
		}
		return &APIError{Code: "network_error", Message: fmt.Sprintf("%s %s: %s", ep.Method, path, err.Error())}
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 32<<20))
	if err != nil {
		return &APIError{Code: "network_error", Message: fmt.Sprintf("%s %s: reading answer: %s", ep.Method, path, err.Error()), Status: res.StatusCode}
	}
	requestID := res.Header.Get("X-Request-Id")
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		var e struct {
			Error *struct {
				Code    string          `json:"code"`
				Message string          `json:"message"`
				Details json.RawMessage `json:"details"`
			} `json:"error"`
		}
		if json.Unmarshal(raw, &e) == nil && e.Error != nil && e.Error.Code != "" {
			return &APIError{Code: e.Error.Code, Message: e.Error.Message, Status: res.StatusCode, Details: e.Error.Details, RequestID: requestID}
		}
		return &APIError{Code: "bad_response", Message: fmt.Sprintf("%s %s: HTTP %d", ep.Method, path, res.StatusCode), Status: res.StatusCode, RequestID: requestID}
	}
	if out != nil && len(raw) > 0 {
		if err := json.Unmarshal(raw, out); err != nil {
			return &APIError{Code: "bad_response", Message: fmt.Sprintf("%s %s: HTTP %d, body is not the expected JSON: %s", ep.Method, path, res.StatusCode, err.Error()), Status: res.StatusCode, RequestID: requestID}
		}
	}
	return nil
}

// All iterates over every item of a paginated list, following cursors. It
// stops at the first error, which it yields with a zero item.
//
//	for s, err := range wavey.All(ctx, api.Streams.ListPage) { ... }
func All[T any](ctx context.Context, page func(ctx context.Context, cursor string) (*List[T], error)) iter.Seq2[T, error] {
	return func(yield func(T, error) bool) {
		cursor := ""
		for {
			res, err := page(ctx, cursor)
			if err != nil {
				var zero T
				yield(zero, err)
				return
			}
			for _, item := range res.Items {
				if !yield(item, nil) {
					return
				}
			}
			if res.Next == nil || *res.Next == "" {
				return
			}
			cursor = *res.Next
		}
	}
}
