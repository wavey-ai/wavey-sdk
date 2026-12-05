package wavey

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

const (
	testKey    = "WK0123456789AB"
	testSecret = "go-secret-0123456789abcdefghijklmnopqrstuvwxyz"
)

var testNow = time.Unix(1_795_000_000, 0)

func jwtCode(err error) string {
	var je *JwtError
	if errors.As(err, &je) {
		return je.Code
	}
	return ""
}

func TestListenerToken(t *testing.T) {
	at := NewAccessToken(testKey, testSecret).SetIdentity("listener-42").SetName("Ada").SetTTL(time.Hour).SetMetadata(`{"plan":"gold"}`).
		AddGrant(Grant{Stream: "main", Listen: Bool(true)})
	tok, err := at.ToJWTAt(testNow)
	if err != nil {
		t.Fatal(err)
	}
	header, payload, err := DecodeJWT(tok)
	if err != nil {
		t.Fatal(err)
	}
	if header["alg"] != "HS256" || header["typ"] != "JWT" || header["kid"] != testKey {
		t.Fatalf("header %v", header)
	}
	if payload["sub"] != "listener-42" || payload["name"] != "Ada" {
		t.Fatalf("payload %v", payload)
	}
	c, err := NewTokenVerifier(testKey, testSecret).VerifyAt(tok, testNow.Add(10*time.Second))
	if err != nil {
		t.Fatal(err)
	}
	if c.Nbf != testNow.Unix() || c.Exp != testNow.Unix()+3600 || c.Iss != testKey {
		t.Fatalf("claims %+v", c)
	}
	if !c.CanListen("main") || c.CanPublish("main") || c.CanListen("other") || c.IsAdmin() {
		t.Fatal("grants wrong")
	}
}

func TestGrantsAreExplicit(t *testing.T) {
	g := NewAccessToken(testKey, testSecret).AddGrant(Grant{Stream: "main"}).Grants()
	raw, _ := json.Marshal(g)
	if string(raw) != `{"stream":{"name":"main","listen":true}}` {
		t.Fatal(string(raw))
	}
	g = NewAccessToken(testKey, testSecret).AddGrant(Grant{Stream: "main", Publish: Bool(true), Listen: Bool(false)}).Grants()
	raw, _ = json.Marshal(g)
	if string(raw) != `{"stream":{"name":"main","listen":false,"publish":true}}` {
		t.Fatal(string(raw))
	}
	g = NewAccessToken(testKey, testSecret).AddGrant(Grant{Cloud: "cld_1"}).AddGrant(Grant{Manage: Bool(true)}).Grants()
	raw, _ = json.Marshal(g)
	if string(raw) != `{"cloud":{"id":"cld_1","manage":true}}` {
		t.Fatal(string(raw))
	}
}

func TestTokenRefusals(t *testing.T) {
	if _, err := NewAccessToken(testKey, testSecret).AddGrant(Grant{Listen: Bool(true)}).SetIdentity("a").ToJWT(); err == nil {
		t.Fatal("listen without stream accepted")
	}
	if _, err := NewAccessToken(testKey, testSecret).AddGrant(Grant{Admin: Bool(true)}).ToJWT(); err == nil {
		t.Fatal("no identity accepted")
	}
	if _, err := NewAccessToken(testKey, testSecret).SetIdentity("a").SetTTL(25 * time.Hour).AddGrant(Grant{Admin: Bool(true)}).ToJWT(); err == nil {
		t.Fatal("25 h accepted")
	}
	if _, err := NewAccessToken(testKey, testSecret).SetIdentity("a").ToJWT(); jwtCode(err) != ErrCodeInvalidClaims {
		t.Fatalf("no grants: %v", err)
	}
	if _, err := NewAccessToken("nope", testSecret).SetIdentity("a").AddGrant(Grant{Admin: Bool(true)}).ToJWT(); jwtCode(err) != ErrCodeInvalidClaims {
		t.Fatalf("bad key: %v", err)
	}
	if _, err := NewAccessToken(testKey, testSecret).SetIdentity("a\nb").AddGrant(Grant{Admin: Bool(true)}).ToJWT(); jwtCode(err) != ErrCodeInvalidClaims {
		t.Fatalf("bad identity: %v", err)
	}
}

func TestEnvironment(t *testing.T) {
	t.Setenv(EnvAPIKey, testKey)
	t.Setenv(EnvAPISecret, testSecret)
	tok, err := NewAccessToken("", "").SetIdentity("env").AddGrant(Grant{Admin: Bool(true)}).ToJWT()
	if err != nil {
		t.Fatal(err)
	}
	if c, err := NewTokenVerifier("", "").Verify(tok); err != nil || c.Sub != "env" || !c.IsAdmin() {
		t.Fatal(c, err)
	}
}

func TestVerifyFailures(t *testing.T) {
	tok, err := CreateAccessToken(CreateTokenOptions{KeyID: testKey, Secret: testSecret, Identity: "a", Grants: Grants{Admin: Bool(true)}, TTL: time.Minute, Now: testNow})
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		lookup SecretLookup
		now    time.Time
		token  string
		code   string
	}{
		{SingleKey(testKey, "other"), testNow, tok, ErrCodeBadSignature},
		{SingleKey(testKey, testSecret), testNow.Add(120 * time.Second), tok, ErrCodeExpired},
		{SingleKey(testKey, testSecret), testNow.Add(-61 * time.Second), tok, ErrCodeNotYetValid},
		{SingleKey("WK0000000000AA", testSecret), testNow, tok, ErrCodeUnknownKey},
		{SingleKey(testKey, testSecret), testNow, "a.b", ErrCodeMalformed},
	}
	for _, c := range cases {
		if _, err := VerifyAccessToken(c.token, c.lookup, VerifyOptions{Now: c.now}); jwtCode(err) != c.code {
			t.Errorf("want %s, got %v", c.code, err)
		}
	}
	if _, err := VerifyAccessToken(tok, SingleKey(testKey, testSecret), VerifyOptions{Now: testNow.Add(119 * time.Second)}); err != nil {
		t.Errorf("within leeway: %v", err)
	}
}

func TestRejectsOtherAlgsAndTampering(t *testing.T) {
	payload := b64urlEncode([]byte(`{"iss":"` + testKey + `","sub":"a","nbf":1,"exp":9999999999,"grants":{"admin":true}}`))
	for _, alg := range []string{"none", "HS512", "RS256"} {
		h := b64urlEncode([]byte(`{"alg":"` + alg + `"}`))
		if _, err := VerifyAccessToken(h+"."+payload+".", SingleKey(testKey, testSecret), VerifyOptions{}); jwtCode(err) != ErrCodeUnsupportedAlg {
			t.Errorf("%s: %v", alg, err)
		}
	}
	tok, _ := CreateAccessToken(CreateTokenOptions{KeyID: testKey, Secret: testSecret, Identity: "a", Grants: Grants{Stream: &StreamGrant{Name: "main"}}, Now: testNow})
	parts := strings.Split(tok, ".")
	raw, _ := b64Decode(parts[1])
	changed := strings.Replace(string(raw), `"name":"main"`, `"name":"main","publish":true`, 1)
	forged := parts[0] + "." + b64urlEncode([]byte(changed)) + "." + parts[2]
	if _, err := VerifyAccessToken(forged, SingleKey(testKey, testSecret), VerifyOptions{Now: testNow}); jwtCode(err) != ErrCodeBadSignature {
		t.Fatalf("tampered: %v", err)
	}
	long, _ := SignJWT(map[string]any{"iss": testKey, "sub": "a", "nbf": testNow.Unix(), "exp": testNow.Unix() + 90000, "grants": map[string]any{"admin": true}}, testSecret, "")
	if _, err := VerifyAccessToken(long, SingleKey(testKey, testSecret), VerifyOptions{Now: testNow}); jwtCode(err) != ErrCodeInvalidClaims {
		t.Fatalf("too long: %v", err)
	}
}

func TestParseDuration(t *testing.T) {
	good := map[string]time.Duration{"90s": 90 * time.Second, "1h30m": 90 * time.Minute, "1d": 24 * time.Hour, "120": 2 * time.Minute}
	for in, want := range good {
		if got, err := ParseDuration(in); err != nil || got != want {
			t.Errorf("%s: %v %v", in, got, err)
		}
	}
	for _, bad := range []string{"", "1x", "h", "0s", "0", "-5", "+5"} {
		if _, err := ParseDuration(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}
