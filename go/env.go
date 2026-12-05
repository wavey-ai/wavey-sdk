package wavey

import (
	"fmt"
	"net/url"
	"os"
	"strings"
)

// Environment variables shared with the other SDKs, the CLI and the agent.
const (
	EnvURL       = "WAVEY_URL"
	EnvAPIKey    = "WAVEY_API_KEY"
	EnvAPISecret = "WAVEY_API_SECRET"
	// EnvToken is a bearer token (a CLI personal token, wvp_...) used instead of key and secret.
	EnvToken = "WAVEY_TOKEN"

	// DefaultURL is the hosted control plane.
	DefaultURL = "https://api.wavey.io"
)

func env(name string) string { return os.Getenv(name) }

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if v != "" {
			return v
		}
	}
	return ""
}

// ResolveURL returns the API base URL without a trailing slash: explicit,
// else WAVEY_URL, else https://api.wavey.io.
func ResolveURL(raw string) (string, error) {
	raw = firstNonEmpty(raw, env(EnvURL), DefaultURL)
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", fmt.Errorf("wavey: URL must be http(s): %s", raw)
	}
	return strings.TrimRight(raw, "/"), nil
}

// Bool returns a pointer to b, for optional fields such as Grant.Listen.
func Bool(b bool) *bool { return &b }
