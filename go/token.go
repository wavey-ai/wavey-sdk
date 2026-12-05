package wavey

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"
)

// Token lifetimes and claim limits (the same as @wavey/protocol).
const (
	TokenDefaultTTL   = 6 * time.Hour
	TokenMaxTTL       = 24 * time.Hour
	MaxNameLength     = 128
	MaxMetadataLength = 4096
)

var (
	apiKeyIDRE  = regexp.MustCompile(`^WK[0-9ABCDEFGHJKMNPQRSTVWXYZ]{12}$`)
	identityBad = regexp.MustCompile(`[\x00-\x1f\x7f]`)
	durationRE  = regexp.MustCompile(`^(\d+)\s*([smhd])`)
)

// IsAPIKeyID reports whether s is an API key id (WK + 12 Crockford base32 characters).
func IsAPIKeyID(s string) bool { return apiKeyIDRE.MatchString(s) }

// StreamGrant lets a token listen to (default) or publish to one stream, by name.
type StreamGrant struct {
	Name string `json:"name"`
	// Listen defaults to true when the stream grant is present.
	Listen *bool `json:"listen,omitempty"`
	// Publish defaults to false.
	Publish *bool `json:"publish,omitempty"`
}

// CloudGrant scopes a token to one cloud: read it, and with Manage change it.
type CloudGrant struct {
	ID     string `json:"id"`
	Manage *bool  `json:"manage,omitempty"`
}

// Grants is what a token may do. Closed by default beyond listening.
type Grants struct {
	Stream *StreamGrant `json:"stream,omitempty"`
	Admin  *bool        `json:"admin,omitempty"`
	Cloud  *CloudGrant  `json:"cloud,omitempty"`
}

// Claims are an access token's claims.
type Claims struct {
	// Iss is the API key id that signed the token.
	Iss string `json:"iss"`
	// Sub is the identity.
	Sub      string `json:"sub"`
	Iat      int64  `json:"iat,omitempty"`
	Nbf      int64  `json:"nbf"`
	Exp      int64  `json:"exp"`
	Jti      string `json:"jti,omitempty"`
	Name     string `json:"name,omitempty"`
	Metadata string `json:"metadata,omitempty"`
	Grants   Grants `json:"grants"`
}

// CanListen reports whether the claims allow listening to stream (by name).
func (c *Claims) CanListen(stream string) bool {
	s := c.Grants.Stream
	return s != nil && s.Name == stream && (s.Listen == nil || *s.Listen)
}

// CanPublish reports whether the claims allow publishing to stream (by name).
func (c *Claims) CanPublish(stream string) bool {
	s := c.Grants.Stream
	return s != nil && s.Name == stream && s.Publish != nil && *s.Publish
}

// IsAdmin reports whether the claims carry whole-project API access.
func (c *Claims) IsAdmin() bool { return c.Grants.Admin != nil && *c.Grants.Admin }

// ParseDuration reads a duration the way the other SDKs do: seconds ("90"),
// or "90s", "10m", "6h", "1d", "1h30m".
func ParseDuration(s string) (time.Duration, error) {
	text := strings.TrimSpace(s)
	if n, err := strconv.ParseInt(text, 10, 64); err == nil && !strings.HasPrefix(text, "-") && !strings.HasPrefix(text, "+") {
		if n <= 0 {
			return 0, fmt.Errorf("wavey: duration must be positive: %s", s)
		}
		return time.Duration(n) * time.Second, nil
	}
	units := map[string]int64{"s": 1, "m": 60, "h": 3600, "d": 86400}
	var total int64
	rest := text
	for rest != "" {
		m := durationRE.FindStringSubmatch(rest)
		if m == nil {
			break
		}
		n, _ := strconv.ParseInt(m[1], 10, 64)
		total += n * units[m[2]]
		rest = rest[len(m[0]):]
	}
	if rest != "" || total <= 0 {
		return 0, fmt.Errorf(`wavey: not a duration: "%s" (use e.g. 90s, 10m, 6h, 1d)`, s)
	}
	return time.Duration(total) * time.Second, nil
}

// jsLen is the length of s as JavaScript counts it (UTF-16 code units).
func jsLen(s string) int { return len(utf16.Encode([]rune(s))) }

func isInteger(v any) bool {
	n, ok := v.(json.Number)
	if !ok {
		return false
	}
	if _, err := n.Int64(); err == nil {
		return true
	}
	f, err := n.Float64()
	return err == nil && f == float64(int64(f))
}

func num(v any) (float64, bool) {
	n, ok := v.(json.Number)
	if !ok {
		return 0, false
	}
	f, err := n.Float64()
	return f, err == nil
}

// ClaimProblems checks the shape of decoded access token claims (from
// DecodeJWT or VerifyJWT); it returns nil when they are valid.
func ClaimProblems(c map[string]any) []string {
	var out []string
	if iss, _ := c["iss"].(string); !IsAPIKeyID(iss) {
		out = append(out, "iss must be an API key id (WK...)")
	}
	if sub, ok := c["sub"].(string); !ok || jsLen(sub) < 1 || jsLen(sub) > 128 || identityBad.MatchString(sub) {
		out = append(out, "sub must be an identity of 1..128 printable chars")
	}
	for _, k := range []string{"nbf", "exp"} {
		if !isInteger(c[k]) {
			out = append(out, k+" must be an integer (seconds)")
		}
	}
	nbf, okN := num(c["nbf"])
	exp, okE := num(c["exp"])
	if okN && okE {
		if exp <= nbf {
			out = append(out, "exp must be after nbf")
		}
		if exp-nbf > TokenMaxTTL.Seconds() {
			out = append(out, fmt.Sprintf("lifetime must be at most %d s", int(TokenMaxTTL.Seconds())))
		}
	}
	if v, present := c["name"]; present {
		if s, ok := v.(string); !ok || jsLen(s) > MaxNameLength {
			out = append(out, fmt.Sprintf("name must be a string of at most %d chars", MaxNameLength))
		}
	}
	if v, present := c["metadata"]; present {
		if s, ok := v.(string); !ok || jsLen(s) > MaxMetadataLength {
			out = append(out, fmt.Sprintf("metadata must be a string of at most %d chars", MaxMetadataLength))
		}
	}
	g, ok := c["grants"].(map[string]any)
	if !ok {
		return append(out, "grants must be an object")
	}
	isBool := func(m map[string]any, k string) bool {
		v, present := m[k]
		if !present {
			return true
		}
		_, ok := v.(bool)
		return ok
	}
	s, hasStream := g["stream"]
	if hasStream {
		sm, ok := s.(map[string]any)
		name, _ := sm["name"].(string)
		if !ok || name == "" {
			out = append(out, "grants.stream.name is required")
		} else {
			if !isBool(sm, "listen") {
				out = append(out, "grants.stream.listen must be boolean")
			}
			if !isBool(sm, "publish") {
				out = append(out, "grants.stream.publish must be boolean")
			}
		}
	}
	if !isBool(g, "admin") {
		out = append(out, "grants.admin must be boolean")
	}
	cl, hasCloud := g["cloud"]
	if hasCloud {
		cm, ok := cl.(map[string]any)
		id, _ := cm["id"].(string)
		if !ok || !strings.HasPrefix(id, "cld_") {
			out = append(out, "grants.cloud.id must be a cloud id")
		} else if !isBool(cm, "manage") {
			out = append(out, "grants.cloud.manage must be boolean")
		}
	}
	if admin, _ := g["admin"].(bool); !hasStream && !admin && !hasCloud {
		out = append(out, "grants must name a stream, admin or a cloud")
	}
	return out
}

// Grant is what AddGrant merges into a token. Any fields may be combined.
type Grant struct {
	// Stream is a stream name in the project, e.g. "main".
	Stream string
	// Listen defaults to true when Stream is set.
	Listen *bool
	// Publish defaults to false: a token publishes only when this is true.
	Publish *bool
	// Admin is whole-project API access (servers only).
	Admin *bool
	// Cloud scopes the token to one cloud (cld_...); Manage lets it change the cloud.
	Cloud  string
	Manage *bool
}

// AccessToken builds a token for a listener, a publisher or a server.
type AccessToken struct {
	apiKey    string
	apiSecret string
	identity  string
	name      string
	metadata  string
	ttl       time.Duration
	grants    Grants
	err       error
}

// NewAccessToken starts a token signed with an API key and secret. Empty
// arguments fall back to WAVEY_API_KEY and WAVEY_API_SECRET.
func NewAccessToken(apiKey, apiSecret string) *AccessToken {
	return &AccessToken{apiKey: firstNonEmpty(apiKey, env(EnvAPIKey)), apiSecret: firstNonEmpty(apiSecret, env(EnvAPISecret)), ttl: TokenDefaultTTL}
}

// SetIdentity sets who the token is for (required).
func (t *AccessToken) SetIdentity(identity string) *AccessToken { t.identity = identity; return t }

// SetName sets a display name.
func (t *AccessToken) SetName(name string) *AccessToken { t.name = name; return t }

// SetMetadata sets a free-form string (JSON is common), at most 4096 characters.
func (t *AccessToken) SetMetadata(metadata string) *AccessToken { t.metadata = metadata; return t }

// SetTTL sets the lifetime (default 6 h, at most 24 h; whole seconds).
func (t *AccessToken) SetTTL(ttl time.Duration) *AccessToken { t.ttl = ttl; return t }

// AddGrant merges g into the token's grants.
func (t *AccessToken) AddGrant(g Grant) *AccessToken {
	if g.Stream != "" && (t.grants.Stream == nil || t.grants.Stream.Name != g.Stream) {
		t.grants.Stream = &StreamGrant{Name: g.Stream}
	}
	if g.Listen != nil || g.Publish != nil {
		if t.grants.Stream == nil {
			t.err = fmt.Errorf(`wavey: listen/publish need a stream: AddGrant(Grant{Stream: "main", Listen: wavey.Bool(true)})`)
			return t
		}
		if g.Listen != nil {
			t.grants.Stream.Listen = Bool(*g.Listen)
		}
		if g.Publish != nil {
			t.grants.Stream.Publish = Bool(*g.Publish)
		}
	}
	if g.Admin != nil {
		t.grants.Admin = Bool(*g.Admin)
	}
	if g.Cloud != "" {
		t.grants.Cloud = &CloudGrant{ID: g.Cloud}
		if g.Manage != nil {
			t.grants.Cloud.Manage = Bool(*g.Manage)
		}
	} else if g.Manage != nil {
		if t.grants.Cloud == nil {
			t.err = fmt.Errorf(`wavey: manage needs a cloud: AddGrant(Grant{Cloud: "cld_...", Manage: wavey.Bool(true)})`)
			return t
		}
		t.grants.Cloud.Manage = Bool(*g.Manage)
	}
	return t
}

// Grants returns the grants as they will be signed. A stream grant always
// carries an explicit Listen (true unless set false).
func (t *AccessToken) Grants() Grants {
	g := Grants{Admin: t.grants.Admin}
	if t.grants.Stream != nil {
		s := *t.grants.Stream
		if s.Listen == nil {
			s.Listen = Bool(true)
		}
		g.Stream = &s
	}
	if t.grants.Cloud != nil {
		c := *t.grants.Cloud
		g.Cloud = &c
	}
	return g
}

// ToJWT signs the token (HS256 with the API secret).
func (t *AccessToken) ToJWT() (string, error) { return t.ToJWTAt(time.Now()) }

// ToJWTAt signs the token as if the time were now (tests).
func (t *AccessToken) ToJWTAt(now time.Time) (string, error) {
	if t.err != nil {
		return "", t.err
	}
	if t.apiKey == "" || t.apiSecret == "" {
		return "", fmt.Errorf("wavey: api key and secret are required (or set %s and %s)", EnvAPIKey, EnvAPISecret)
	}
	if t.identity == "" {
		return "", fmt.Errorf("wavey: identity is required: SetIdentity(...)")
	}
	return CreateAccessToken(CreateTokenOptions{
		KeyID: t.apiKey, Secret: t.apiSecret, Identity: t.identity, Grants: t.Grants(),
		TTL: t.ttl, Name: t.name, Metadata: t.metadata, Now: now,
	})
}

// CreateTokenOptions are the inputs of CreateAccessToken.
type CreateTokenOptions struct {
	KeyID, Secret, Identity string
	Grants                  Grants
	// TTL defaults to TokenDefaultTTL; at most TokenMaxTTL, whole seconds.
	TTL                 time.Duration
	Name, Metadata, Jti string
	// Now replaces the current time (tests).
	Now time.Time
}

// CreateAccessToken validates the claims and signs them (header kid = key id).
func CreateAccessToken(o CreateTokenOptions) (string, error) {
	ttl := o.TTL
	if ttl == 0 {
		ttl = TokenDefaultTTL
	}
	if ttl < time.Second || ttl > TokenMaxTTL || ttl%time.Second != 0 {
		return "", fmt.Errorf("wavey: ttl must be whole seconds in 1s..%s", TokenMaxTTL)
	}
	now := o.Now
	if now.IsZero() {
		now = time.Now()
	}
	n := now.Unix()
	claims := Claims{Iss: o.KeyID, Sub: o.Identity, Iat: n, Nbf: n, Exp: n + int64(ttl/time.Second), Jti: o.Jti, Name: o.Name, Metadata: o.Metadata, Grants: o.Grants}
	if problems := ClaimProblems(claimsMap(claims)); len(problems) > 0 {
		return "", jwtErr(ErrCodeInvalidClaims, "%s", strings.Join(problems, "; "))
	}
	return SignJWT(claims, o.Secret, o.KeyID)
}

func claimsMap(c Claims) map[string]any {
	raw, _ := json.Marshal(c)
	var m map[string]any
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.UseNumber()
	_ = dec.Decode(&m)
	return m
}

// SecretLookup returns the secret for a key id, or "" when the key is unknown or revoked.
type SecretLookup func(keyID string) string

// SingleKey is a SecretLookup for one key.
func SingleKey(apiKey, apiSecret string) SecretLookup {
	return func(kid string) string {
		if kid == apiKey {
			return apiSecret
		}
		return ""
	}
}

// VerifyAccessToken checks a token: signature (with the secret of the key in
// iss), validity window and claim shapes. Errors are *JwtError.
func VerifyAccessToken(token string, lookup SecretLookup, opts VerifyOptions) (*Claims, error) {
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
	if problems := ClaimProblems(verified); len(problems) > 0 {
		return nil, jwtErr(ErrCodeInvalidClaims, "%s", strings.Join(problems, "; "))
	}
	raw, _ := json.Marshal(verified)
	var c Claims
	if err := json.Unmarshal(raw, &c); err != nil {
		return nil, jwtErr(ErrCodeInvalidClaims, "%s", err.Error())
	}
	return &c, nil
}

// TokenVerifier checks tokens signed with your keys (the reverse of AccessToken).
type TokenVerifier struct{ lookup SecretLookup }

// NewTokenVerifier checks tokens of one key; empty arguments fall back to the environment.
func NewTokenVerifier(apiKey, apiSecret string) *TokenVerifier {
	return &TokenVerifier{lookup: SingleKey(firstNonEmpty(apiKey, env(EnvAPIKey)), firstNonEmpty(apiSecret, env(EnvAPISecret)))}
}

// NewTokenVerifierWithLookup checks tokens of several keys.
func NewTokenVerifierWithLookup(lookup SecretLookup) *TokenVerifier {
	return &TokenVerifier{lookup: lookup}
}

// Verify returns the claims, or a *JwtError (bad_signature, expired, unknown_key, ...).
func (v *TokenVerifier) Verify(token string) (*Claims, error) {
	return VerifyAccessToken(token, v.lookup, VerifyOptions{})
}

// VerifyAt is Verify at a given time (tests).
func (v *TokenVerifier) VerifyAt(token string, now time.Time) (*Claims, error) {
	return VerifyAccessToken(token, v.lookup, VerifyOptions{Now: now})
}
