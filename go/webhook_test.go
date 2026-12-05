package wavey

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const testEvent = `{"id":"evt_01","event":"stream_started","created_at":"2026-11-24T10:00:00.000Z","project_id":"prj_01","stream":{"id":"str_1","name":"main","mesh_stream_id":"3001","status":"live"}}`

func TestWebhookReceiver(t *testing.T) {
	body := []byte(testEvent)
	auth, err := SignWebhookBody(body, testKey, testSecret, testNow)
	if err != nil {
		t.Fatal(err)
	}
	r := NewWebhookReceiver(testKey, testSecret)
	for _, h := range []string{auth, "Bearer " + auth} {
		ev, err := r.ReceiveAt(body, h, testNow)
		if err != nil {
			t.Fatal(err)
		}
		if ev.ID != "evt_01" || ev.Event != "stream_started" || ev.Stream == nil || *ev.Stream.MeshStreamID != "3001" || !bytes.Equal(ev.Raw, body) {
			t.Fatalf("%+v", ev)
		}
	}
	var pretty bytes.Buffer
	_ = json.Indent(&pretty, body, "", "  ")
	for _, b := range [][]byte{[]byte(strings.Replace(testEvent, "stream_started", "stream_ended", 1)), pretty.Bytes()} {
		if _, err := r.ReceiveAt(b, auth, testNow); jwtCode(err) != ErrCodeInvalidClaims {
			t.Errorf("changed body: %v", err)
		}
	}
	cases := []struct {
		r    *WebhookReceiver
		auth string
		now  time.Time
		code string
	}{
		{NewWebhookReceiver(testKey, "other"), auth, testNow, ErrCodeBadSignature},
		{NewWebhookReceiver("WK0000000000AA", testSecret), auth, testNow, ErrCodeUnknownKey},
		{r, auth, testNow.Add(6 * time.Minute), ErrCodeExpired},
		{r, "", testNow, ErrCodeMalformed},
		{r, "garbage", testNow, ErrCodeMalformed},
	}
	for _, c := range cases {
		if _, err := c.r.ReceiveAt(body, c.auth, c.now); jwtCode(err) != c.code {
			t.Errorf("want %s: %v", c.code, err)
		}
	}
	secrets := map[string]string{testKey: testSecret}
	if _, err := NewWebhookReceiverWithLookup(func(k string) string { return secrets[k] }).ReceiveAt(body, auth, testNow); err != nil {
		t.Fatal(err)
	}
}

func TestWebhookReceiveRequestAndNonEvent(t *testing.T) {
	body := []byte(testEvent)
	auth, _ := SignWebhookBody(body, testKey, testSecret, time.Time{})
	req := httptest.NewRequest("POST", "/wavey", bytes.NewReader(body))
	req.Header.Set("Authorization", auth)
	if ev, err := NewWebhookReceiver(testKey, testSecret).ReceiveRequest(req); err != nil || ev.ID != "evt_01" {
		t.Fatal(ev, err)
	}
	other := []byte(`{"id":"evt_1","event":"not_an_event"}`)
	auth2, _ := SignWebhookBody(other, testKey, testSecret, testNow)
	if _, err := NewWebhookReceiver(testKey, testSecret).ReceiveAt(other, auth2, testNow); jwtCode(err) != ErrCodeMalformed {
		t.Fatal(err)
	}
}
