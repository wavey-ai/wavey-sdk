// Command crosscheck is the Go side of sdks/go/test/crosscheck.test.ts: it
// reads a JSON list of operations on stdin, runs each with the SDK, and
// prints a JSON list of results.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"time"

	wavey "github.com/wavey-ai/wavey-sdk/go"
)

type op struct {
	Op       string         `json:"op"`
	Key      string         `json:"key"`
	Secret   string         `json:"secret"`
	Identity string         `json:"identity"`
	Name     string         `json:"name"`
	Metadata string         `json:"metadata"`
	TTL      int            `json:"ttl"`
	Now      int64          `json:"now"`
	Grant    map[string]any `json:"grant"`
	Token    string         `json:"token"`
	Body     string         `json:"body"`
	Auth     string         `json:"auth"`
}

func at(now int64) time.Time {
	if now == 0 {
		return time.Now()
	}
	return time.Unix(now, 0)
}

func boolPtr(m map[string]any, k string) *bool {
	if v, ok := m[k].(bool); ok {
		return &v
	}
	return nil
}

func run(o op) map[string]any {
	fail := func(err error) map[string]any {
		var je *wavey.JwtError
		if errors.As(err, &je) {
			return map[string]any{"error": je.Code, "message": je.Message}
		}
		return map[string]any{"error": "other", "message": err.Error()}
	}
	switch o.Op {
	case "sign_token":
		g := wavey.Grant{Listen: boolPtr(o.Grant, "listen"), Publish: boolPtr(o.Grant, "publish"), Admin: boolPtr(o.Grant, "admin"), Manage: boolPtr(o.Grant, "manage")}
		g.Stream, _ = o.Grant["stream"].(string)
		g.Cloud, _ = o.Grant["cloud"].(string)
		ttl := time.Duration(o.TTL) * time.Second
		tok, err := wavey.NewAccessToken(o.Key, o.Secret).SetIdentity(o.Identity).SetName(o.Name).SetMetadata(o.Metadata).SetTTL(ttl).AddGrant(g).ToJWTAt(at(o.Now))
		if err != nil {
			return fail(err)
		}
		return map[string]any{"token": tok}
	case "verify_token":
		c, err := wavey.NewTokenVerifier(o.Key, o.Secret).VerifyAt(o.Token, at(o.Now))
		if err != nil {
			return fail(err)
		}
		return map[string]any{"claims": c}
	case "sign_webhook":
		auth, err := wavey.SignWebhookBody([]byte(o.Body), o.Key, o.Secret, at(o.Now))
		if err != nil {
			return fail(err)
		}
		return map[string]any{"auth": auth}
	case "verify_webhook":
		ev, err := wavey.NewWebhookReceiver(o.Key, o.Secret).ReceiveAt([]byte(o.Body), o.Auth, at(o.Now))
		if err != nil {
			return fail(err)
		}
		return map[string]any{"event": ev}
	case "endpoints":
		out := map[string][2]string{}
		for k, v := range wavey.Endpoints {
			out[k] = [2]string{v.Method, v.Path}
		}
		return map[string]any{"endpoints": out}
	}
	return map[string]any{"error": "unknown_op"}
}

func main() {
	var ops []op
	if err := json.NewDecoder(os.Stdin).Decode(&ops); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	out := make([]map[string]any, len(ops))
	for i, o := range ops {
		out[i] = run(o)
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(out)
}
