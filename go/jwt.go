package wavey

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strings"
	"time"
)

// ClockLeeway is the clock skew allowed on nbf and exp.
const ClockLeeway = 60 * time.Second

// JWT error codes (the same as @wavey/protocol's JwtError codes).
const (
	ErrCodeMalformed      = "malformed"
	ErrCodeUnsupportedAlg = "unsupported_alg"
	ErrCodeBadSignature   = "bad_signature"
	ErrCodeExpired        = "expired"
	ErrCodeNotYetValid    = "not_yet_valid"
	ErrCodeMissingExp     = "missing_exp"
	ErrCodeInvalidClaims  = "invalid_claims"
	ErrCodeUnknownKey     = "unknown_key"
)

// JwtError is returned when a token or a webhook fails a check. Code names which.
type JwtError struct {
	Code    string
	Message string
}

func (e *JwtError) Error() string { return fmt.Sprintf("wavey: %s: %s", e.Code, e.Message) }

func jwtErr(code, format string, args ...any) *JwtError {
	return &JwtError{Code: code, Message: fmt.Sprintf(format, args...)}
}

var (
	b64Chars = regexp.MustCompile(`^[A-Za-z0-9+/_-]*=*$`)
	bearerRE = regexp.MustCompile(`(?i)^Bearer\s+(\S+)\s*$`)
)

func b64urlEncode(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }

// b64Decode accepts base64 and base64url, padded or not (as the protocol's base64Decode).
func b64Decode(s string) ([]byte, error) {
	if !b64Chars.MatchString(s) {
		return nil, fmt.Errorf("invalid base64 character")
	}
	s = strings.TrimRight(s, "=")
	s = strings.NewReplacer("+", "-", "/", "_").Replace(s)
	if len(s)%4 == 1 {
		return nil, fmt.Errorf("invalid base64 length")
	}
	return base64.RawURLEncoding.DecodeString(s)
}

func sha256Base64(b []byte) string {
	sum := sha256.Sum256(b)
	return base64.StdEncoding.EncodeToString(sum[:])
}

func marshalJSON(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return bytes.TrimRight(buf.Bytes(), "\n"), nil
}

func hmacSHA256(secret string, data string) ([]byte, error) {
	if secret == "" {
		return nil, fmt.Errorf("wavey: JWT secret must be a non-empty string")
	}
	m := hmac.New(sha256.New, []byte(secret))
	m.Write([]byte(data))
	return m.Sum(nil), nil
}

// SignJWT signs payload as an HS256 JWT; the HMAC key is the UTF-8 bytes of secret.
func SignJWT(payload any, secret, kid string) (string, error) {
	header := map[string]string{"alg": "HS256", "typ": "JWT"}
	if kid != "" {
		header["kid"] = kid
	}
	h, err := marshalJSON(header)
	if err != nil {
		return "", err
	}
	p, err := marshalJSON(payload)
	if err != nil {
		return "", err
	}
	input := b64urlEncode(h) + "." + b64urlEncode(p)
	sig, err := hmacSHA256(secret, input)
	if err != nil {
		return "", err
	}
	return input + "." + b64urlEncode(sig), nil
}

// DecodeJWT splits and parses a token WITHOUT checking its signature. Use it
// only to find which key signed it (iss or kid), then verify.
func DecodeJWT(token string) (header, payload map[string]any, err error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil, nil, jwtErr(ErrCodeMalformed, "token must have three parts")
	}
	parse := func(s string) (map[string]any, error) {
		raw, err := b64Decode(s)
		if err != nil {
			return nil, err
		}
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.UseNumber()
		var v any
		if err := dec.Decode(&v); err != nil {
			return nil, err
		}
		if dec.More() {
			return nil, fmt.Errorf("trailing data")
		}
		m, ok := v.(map[string]any)
		if !ok {
			return nil, errNotObject
		}
		return m, nil
	}
	header, herr := parse(parts[0])
	payload, perr := parse(parts[1])
	if herr == errNotObject || perr == errNotObject {
		return nil, nil, jwtErr(ErrCodeMalformed, "token header and payload must be JSON objects")
	}
	if herr != nil || perr != nil {
		return nil, nil, jwtErr(ErrCodeMalformed, "token header or payload is not base64url JSON")
	}
	if header["alg"] != "HS256" {
		return nil, nil, jwtErr(ErrCodeUnsupportedAlg, "unsupported alg %v", header["alg"])
	}
	return header, payload, nil
}

var errNotObject = fmt.Errorf("not an object")

// VerifyOptions tunes VerifyJWT. The zero value checks against the current time with ClockLeeway.
type VerifyOptions struct {
	// Now replaces the current time (tests).
	Now time.Time
	// Leeway replaces ClockLeeway when non-zero.
	Leeway time.Duration
	// AllowMissingExp accepts tokens without exp (default: refused).
	AllowMissingExp bool
}

func numberClaim(v any) (float64, bool) {
	n, ok := v.(json.Number)
	if !ok {
		return 0, false
	}
	f, err := n.Float64()
	if err != nil || math.IsInf(f, 0) || math.IsNaN(f) {
		return 0, false
	}
	return f, true
}

// VerifyJWT checks the signature, nbf and exp, and returns the payload.
func VerifyJWT(token, secret string, opts VerifyOptions) (map[string]any, error) {
	_, payload, err := DecodeJWT(token)
	if err != nil {
		return nil, err
	}
	parts := strings.Split(token, ".")
	sig, err := b64Decode(parts[2])
	if err != nil {
		return nil, jwtErr(ErrCodeMalformed, "signature is not base64url")
	}
	want, err := hmacSHA256(secret, parts[0]+"."+parts[1])
	if err != nil {
		return nil, err
	}
	if !hmac.Equal(sig, want) {
		return nil, jwtErr(ErrCodeBadSignature, "signature does not match")
	}
	now := opts.Now
	if now.IsZero() {
		now = time.Now()
	}
	t := float64(now.Unix())
	leeway := opts.Leeway
	if leeway == 0 {
		leeway = ClockLeeway
	}
	lw := leeway.Seconds()
	if exp, present := payload["exp"]; !present {
		if !opts.AllowMissingExp {
			return nil, jwtErr(ErrCodeMissingExp, "token has no exp")
		}
	} else if e, ok := numberClaim(exp); !ok {
		return nil, jwtErr(ErrCodeInvalidClaims, "exp must be a number")
	} else if t-lw >= e {
		return nil, jwtErr(ErrCodeExpired, "token has expired")
	}
	if nbf, present := payload["nbf"]; present {
		n, ok := numberClaim(nbf)
		if !ok {
			return nil, jwtErr(ErrCodeInvalidClaims, "nbf must be a number")
		}
		if t+lw < n {
			return nil, jwtErr(ErrCodeNotYetValid, "token is not valid yet")
		}
	}
	return payload, nil
}

// BearerToken returns the token of an "Authorization: Bearer <token>" value, or "".
func BearerToken(header string) string {
	if m := bearerRE.FindStringSubmatch(header); m != nil {
		return m[1]
	}
	return ""
}
