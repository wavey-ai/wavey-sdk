package wavey

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

type logged struct {
	Method, Path, Query string
	Body                map[string]any
}

type fakeAPI struct {
	mu         sync.Mutex
	log        []logged
	jobsPolled int
}

func (f *fakeAPI) send(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Request-Id", "req_test")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func (f *fakeAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	raw, _ := io.ReadAll(r.Body)
	var body map[string]any
	_ = json.Unmarshal(raw, &body)
	f.mu.Lock()
	f.log = append(f.log, logged{r.Method, r.URL.EscapedPath(), r.URL.RawQuery, body})
	f.mu.Unlock()
	auth := r.Header.Get("Authorization")
	if !strings.HasPrefix(auth, "Bearer ") {
		f.send(w, 401, map[string]any{"error": map[string]any{"code": "unauthorized", "message": "no token"}})
		return
	}
	if tok := auth[7:]; tok != "wvp_personal" {
		c, err := NewTokenVerifier(testKey, testSecret).Verify(tok)
		if err != nil || !c.IsAdmin() || c.Sub != "server-sdk" {
			f.send(w, 401, map[string]any{"error": map[string]any{"code": "invalid_token", "message": "bad token"}})
			return
		}
	}
	p := r.URL.EscapedPath()
	switch {
	case p == "/v1/projects" && r.Method == "GET":
		f.send(w, 200, map[string]any{"items": []any{map[string]any{"id": "prj_1", "slug": "radio"}}, "next": nil})
	case p == "/v1/projects/prj_1/streams" && r.Method == "POST":
		body["id"] = "str_1"
		f.send(w, 200, body)
	case p == "/v1/projects/prj_1/streams" && r.Method == "GET":
		if r.URL.Query().Get("cursor") == "c2" {
			f.send(w, 200, map[string]any{"items": []any{map[string]any{"id": "str_3"}}, "next": nil})
		} else {
			f.send(w, 200, map[string]any{"items": []any{map[string]any{"id": "str_1"}, map[string]any{"id": "str_2"}}, "next": "c2"})
		}
	case p == "/v1/projects/prj_1/streams/no%20such":
		f.send(w, 404, map[string]any{"error": map[string]any{"code": "not_found", "message": "no stream"}})
	case p == "/v1/projects/prj_1/clouds/cld_1/scale":
		f.send(w, 200, map[string]any{"cloud": map[string]any{"id": "cld_1"}, "job": map[string]any{"id": "job_1", "status": "queued"}})
	case p == "/v1/projects/prj_1/clouds/cld_1/deploy/check" && r.Method == "POST":
		if body["watchdog_hours"] == float64(5) {
			f.send(w, 400, map[string]any{"error": map[string]any{"code": "invalid_body", "message": "watchdog_hours 5 is above the limit of agent operator",
				"details": map[string]any{"reason": "beyond_agent_limit", "watchdog_hours": 5, "max_watchdog_hours": 3, "agent_id": "agt_1", "agent_name": "operator", "problems": []any{"watchdog_hours 5 is above the limit of agent operator"}}}})
			return
		}
		f.send(w, 200, map[string]any{"ok": true, "cloud_id": "cld_1", "watchdog_hours": body["watchdog_hours"], "kit": map[string]any{"id": "kit_1"}, "streams_to_place": []any{"str_9"},
			"streams_to_place_named": []any{map[string]any{"id": "str_9", "name": "talkback"}}})
	case strings.HasPrefix(p, "/v1/projects/prj_1/clouds/cld_1/jobs/job_1"):
		f.mu.Lock()
		f.jobsPolled++
		n := f.jobsPolled
		f.mu.Unlock()
		status := "running"
		if n >= 3 {
			status = "succeeded"
		}
		f.send(w, 200, map[string]any{"id": "job_1", "status": status, "progress": map[string]any{"step": "s" + string(rune('0'+n)), "message": ""}})
	case p == "/v1/projects/prj_1/webhooks" && r.Method == "POST":
		body["id"] = "wh_1"
		f.send(w, 200, body)
	case p == "/v1/projects/prj_1/usage":
		f.send(w, 200, map[string]any{"project_id": "prj_1", "rows": []any{}, "rates": map[string]any{"final": false}})
	case p == "/v1/projects/prj_1/clouds/cld_1/metrics":
		f.send(w, 200, map[string]any{"cloud_id": "cld_1", "series": []any{map[string]any{"name": "listeners", "region": nil, "unit": "count", "points": []any{[]any{1000, 5}, []any{2000, nil}}}},
			"stalls":           map[string]any{"from_ms": 1, "to_ms": 2, "listeners": 4, "listeners_stalled": 3, "underruns": 6, "stall_ms": 179, "stall_ms_listeners": 3, "stall_ms_underruns": 5},
			"stalls_by_region": []any{map[string]any{"region": "gb-lon", "from_ms": 1, "to_ms": 2, "listeners": 1, "listeners_stalled": 1, "underruns": 1, "stall_ms": nil, "stall_ms_listeners": 0, "stall_ms_underruns": nil}}})
	case p == "/v1/projects/prj_1/clouds/cld_2":
		f.send(w, 200, map[string]any{"id": "cld_2", "watchdog_refused": true, "watchdog_refusal_reason": "beyond_agent_limit", "watchdog_refusal_max_hours": 4, "agent_max_watchdog_hours": 4, "agent_name": "operator"})
	case p == "/v1/whoami":
		f.send(w, 200, map[string]any{"kind": "admin_token", "project": map[string]any{"id": "prj_1", "org_id": "org_1", "slug": "radio", "name": "Radio"},
			"grants": map[string]any{"cloud": map[string]any{"id": "cld_1", "manage": true}}, "cloud": map[string]any{"id": "cld_1", "name": "main", "manage": true},
			"key_id": testKey, "subject": "server-sdk", "user": nil, "expires_at": "2026-11-26T21:00:00.000Z"})
	case p == "/v1/projects/prj_1/linode/connections/lnc_1/agent":
		f.send(w, 200, map[string]any{"connection_id": "lnc_1", "status": "verified", "usable": true, "unusable_reason": nil, "agent_id": "agt_m", "agent_name": "managed-1", "agent_online": true, "agent_revoked": false, "max_watchdog_hours": 3})
	case p == "/v1/projects/prj_1/linode/connections/lnc_2/agent":
		f.send(w, 200, map[string]any{"connection_id": "lnc_2", "status": "verified", "usable": false, "unusable_reason": "agent_revoked", "agent_id": "agt_m", "agent_name": "managed-1", "agent_online": false, "agent_revoked": true, "max_watchdog_hours": nil})
	case p == "/v1/projects/prj_1/streams/later-route":
		f.send(w, 404, map[string]any{"error": map[string]any{"code": "not_found", "message": "no route for GET " + p, "details": map[string]any{"reason": "no_route", "method": "GET", "path": p}}})
	case p == "/v1/projects/prj_1/streams/proxy-route":
		f.send(w, 502, map[string]any{"error": map[string]any{"code": "internal", "message": "no route for GET " + p, "details": map[string]any{"reason": "no_route", "method": "GET", "path": p}}})
	case p == "/v1/projects/prj_1/streams/older-route":
		f.send(w, 404, map[string]any{"error": map[string]any{"code": "not_found", "message": "no route for GET " + p}})
	case p == "/v1/projects/prj_1/clouds/cld_3":
		f.send(w, 200, map[string]any{"id": "cld_3", "agent_id": "agt_1", "agent_name": "operator", "agent_revoked": true, "agent_revoked_at": "2026-11-26T10:00:00.000Z", "agent_max_watchdog_hours": nil})
	case p == "/v1/projects/prj_1/clouds/cld_1" && r.Method == "PATCH":
		f.send(w, 200, map[string]any{"id": "cld_1", "caps": body["caps"], "job": map[string]any{"id": "job_p", "kind": "policy", "status": "queued"}})
	case p == "/v1/projects/prj_1/clouds/cld_1/watchdog":
		f.send(w, 200, map[string]any{"id": "cld_1", "watchdog_deadline": "2026-11-26T18:00:00.000Z", "watchdog_deadline_source": "requested",
			"watchdog_agent_deadline": "2026-11-26T17:00:00.000Z", "watchdog_refused": true, "watchdog_refusal_reason": nil})
	case p == "/v1/projects/prj_1/jobs":
		f.send(w, 200, map[string]any{"items": []any{map[string]any{"id": "job_9", "cloud_name": "main", "run_id": "wv12345678"}}, "next": nil})
	case p == "/v1/projects/prj_1/jobs/job_9":
		f.send(w, 200, map[string]any{"id": "job_9", "cloud_name": "main"})
	case p == "/v1/projects/prj_1/streams/main/metrics":
		f.send(w, 200, map[string]any{"stream_id": "str_1", "cloud_id": nil, "hosted_region": "us-east", "window_s": 1800, "series": []any{
			map[string]any{"name": "listeners", "region": nil, "unit": "count", "points": []any{}, "stream_id": "str_1", "scope": "stream"},
		}, "latest": map[string]any{"p50": 52, "p99": nil, "loss": 0, "first_audio": nil, "window_s": 60, "listeners": 1, "listeners_window_s": 15,
			"qoe_listeners": 3, "underruns_per_min": 3, "stall_ms_per_min": nil, "stall_ms_listeners": 0},
			"stall_series":     []any{map[string]any{"name": "stall_ms", "region": nil, "unit": "ms", "points": []any{[]any{1000, 80}}, "scope": "stream"}},
			"stalls":           map[string]any{"from_ms": 1, "to_ms": 2, "listeners": 3, "listeners_stalled": 2, "underruns": 3, "stall_ms": 80, "stall_ms_listeners": 2, "stall_ms_underruns": 2},
			"stalls_by_region": []any{map[string]any{"region": "us-east", "from_ms": 1, "to_ms": 2, "listeners": 2, "listeners_stalled": 1, "underruns": 2, "stall_ms": 80, "stall_ms_listeners": 2, "stall_ms_underruns": 2}}})
	case p == "/v1/projects/prj_1/quota":
		f.send(w, 200, map[string]any{"project_id": "prj_1", "plan": map[string]any{"id": "preview", "name": "Preview", "max_streams": 10, "max_concurrent_listeners": 500, "max_publish_minutes_per_day": 2880, "updated_at": "2026-11-26T00:00:00.000Z"},
			"overrides": map[string]any{"max_streams": nil, "max_concurrent_listeners": 50, "max_publish_minutes_per_day": nil, "max_cloud_hourly_usd": nil, "max_cloud_nodes": nil},
			"limits":    map[string]any{"max_streams": 10, "max_concurrent_listeners": 50, "max_publish_minutes_per_day": 2880},
			"usage":     map[string]any{"streams": 2, "concurrent_listeners": 3, "publish_minutes_today": 12.5}, "scope": "hosted", "cloud_caps": map[string]any{"max_nodes": 40, "max_hourly_usd": 1}})
	case p == "/v1/projects/prj_1/clouds/cld_1/jobs":
		f.send(w, 200, map[string]any{"items": []any{map[string]any{"id": "job_2", "run_id": "wv12345678", "cloud_name": "main"}}, "next": nil})
	case p == "/v1/projects/prj_1/streams/main/listeners":
		f.send(w, 200, map[string]any{"stream_id": "str_1", "total": 2, "by_region": []any{}, "by_lane": []any{}, "items": []any{}, "next": nil,
			"stalls":           map[string]any{"from_ms": 1, "to_ms": 2, "listeners": 2, "listeners_stalled": 1, "underruns": 2, "stall_ms": 80, "stall_ms_listeners": 1, "stall_ms_underruns": 2},
			"stalls_by_region": []any{map[string]any{"region": "gb-lon", "from_ms": 1, "to_ms": 2, "listeners": 1, "listeners_stalled": 1, "underruns": 1, "stall_ms": nil, "stall_ms_listeners": 0, "stall_ms_underruns": nil}}})
	case p == "/v1/projects/prj_1/events":
		f.send(w, 200, map[string]any{"items": []any{map[string]any{"id": "evt_2", "kind": "scale_up", "cloud_id": "cld_1", "cloud_name": "main", "data": map[string]any{"job_id": "job_7"}}}, "next": nil})
	case p == "/v1/projects/prj_1/clouds/cld_1/events":
		f.send(w, 200, map[string]any{"items": []any{map[string]any{"id": "evt_1", "kind": "scale_up", "data": map[string]any{"job_id": "job_7", "hourly_usd": 0.378}}}, "next": nil})
	case p == "/v1/projects/prj_1/clouds/cld_4" && r.Method == "PATCH":
		_, hasConn := body["linode_connection_id"]
		f.send(w, 200, map[string]any{"id": "cld_4", "agent_id": body["agent_id"], "linode_connection_id": body["linode_connection_id"], "caps": map[string]any{"max_nodes": 40, "max_hourly_usd": 1}, "job": nil, "sent_connection": hasConn})
	case p == "/v1/projects/prj_1/clouds/cld_gone/teardown":
		f.send(w, 409, map[string]any{"error": map[string]any{"code": "conflict", "message": "the cloud has no agent: …", "details": map[string]any{"reason": "agent_revoked", "agent_id": "agt_1",
			"agent_name": "studio", "mark_down_by": "owner", "mark_down_path": "/v1/projects/prj_1/clouds/cld_gone/mark-down", "cleanup_path": "/v1/projects/prj_1/clouds/cld_gone/mark-down", "next_action": "mark_down"}}})
	case p == "/v1/projects/prj_1/clouds/cld_1/mark-down" && r.Method == "GET":
		f.send(w, 200, map[string]any{"cloud_id": "cld_1", "cloud_name": "main", "status": "running", "kind": "byo", "agent_id": "agt_1", "agent_name": "studio", "agent_gone": "agent_revoked",
			"linode_connection_id": nil, "mark_down_by": "owner", "mark_down_path": "/v1/projects/prj_1/clouds/cld_1/mark-down",
			"owner_mark_down": map[string]any{"allowed": true, "refusal": nil, "message": nil}, "next_action": "mark_down",
			"cleanup": map[string]any{"run_id": "wv12345678", "run_tag": "needletail-small-mesh-wv12345678", "shared_tags": []any{"needletail-qualification"}, "instance_label_pattern": "ntsm-wv12345678-*",
				"firewall_label": "ntsm-wv12345678", "vlan_label_pattern": "ntsm-wv12345678-*", "vlan_labels": []any{"ntsm-wv12345678-us-east"}, "removed_by_wavey": []any{}, "steps": []any{"delete"},
				"sweep_command": "wavey-agent sweep --run wv12345678", "sweep_delete_command": "wavey-agent sweep --run wv12345678 --yes",
				"steps_detail": []any{map[string]any{"kind": "command", "text": "sweep", "commands": []any{"wavey-agent sweep --run wv12345678", "wavey-agent sweep --run wv12345678 --yes"}}, map[string]any{"kind": "api", "text": "mark down", "method": "POST", "path": "/v1/projects/prj_1/clouds/cld_1/mark-down"}}}})
	case p == "/v1/projects/prj_1/clouds/cld_1/mark-down" && r.Method == "POST":
		if body["instances_removed"] != true {
			f.send(w, 400, map[string]any{"error": map[string]any{"code": "invalid_body", "message": "instances_removed must be true"}})
			return
		}
		f.send(w, 200, map[string]any{"id": "cld_1", "status": "down", "run_id": nil, "marked_down": map[string]any{"run_id": "wv12345678", "was": "running", "cancelled_jobs": []any{},
			"by_role": "owner", "removed_by_wavey": []any{"dns: *.wv12345678.ntc.wavey.io"}, "instances_verified_by_wavey": false, "reason": body["reason"]}})
	case p == "/v1/projects/broken":
		w.WriteHeader(502)
		_, _ = w.Write([]byte("bad gw"))
	case p == "/v1/projects/slow":
		time.Sleep(300 * time.Millisecond)
		f.send(w, 200, map[string]any{})
	default:
		f.send(w, 404, map[string]any{"error": map[string]any{"code": "not_found", "message": p}})
	}
}

func newFake(t *testing.T) (*fakeAPI, *WaveyAPI, string) {
	f := &fakeAPI{}
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	api, err := NewWaveyAPI(srv.URL+"/", testKey, testSecret)
	if err != nil {
		t.Fatal(err)
	}
	return f, api, srv.URL
}

func TestFindsProjectAndCreatesStream(t *testing.T) {
	f, api, _ := newFake(t)
	ctx := context.Background()
	s, err := api.Streams.Create(ctx, StreamCreateRequest{Name: "main", Codec: "opus-custom", FrameUS: 1000})
	if err != nil {
		t.Fatal(err)
	}
	if s.ID != "str_1" || s.Codec != "opus-custom" || s.FrameUS != 1000 {
		t.Fatalf("%+v", s)
	}
	if _, err := api.Webhooks.Create(ctx, WebhookCreateRequest{URL: "https://example.test/w", Events: []string{"scale_up"}}); err != nil {
		t.Fatal(err)
	}
	n := 0
	for _, l := range f.log {
		if l.Path == "/v1/projects" {
			n++
			if l.Query != "limit=2" {
				t.Errorf("query %s", l.Query)
			}
		}
	}
	if n != 1 {
		t.Fatalf("project looked up %d times (shared cache)", n)
	}
	if got := f.log[len(f.log)-1].Body["key_id"]; got != testKey {
		t.Fatalf("webhook key_id %v", got)
	}
	if _, ok := f.log[1].Body["cloud_id"]; ok {
		t.Fatal("empty cloud_id sent")
	}
}

func TestAllPaginates(t *testing.T) {
	_, api, _ := newFake(t)
	var ids []string
	for s, err := range All(context.Background(), api.Streams.ListPage) {
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, s.ID)
	}
	if strings.Join(ids, ",") != "str_1,str_2,str_3" {
		t.Fatal(ids)
	}
}

func TestErrors(t *testing.T) {
	_, api, url := newFake(t)
	ctx := context.Background()
	_, err := api.Streams.Get(ctx, "no such")
	var ae *APIError
	if !errors.As(err, &ae) || ae.Code != "not_found" || ae.Status != 404 || ae.RequestID != "req_test" {
		t.Fatalf("%v", err)
	}
	_, err = api.Projects.Get(ctx, "broken")
	if !errors.As(err, &ae) || ae.Code != "bad_response" || ae.Status != 502 {
		t.Fatalf("%v", err)
	}
	slow, _ := NewWaveyAPI(url, testKey, testSecret, WithTimeout(50*time.Millisecond))
	_, err = slow.Projects.Get(ctx, "slow")
	if !errors.As(err, &ae) || ae.Code != "timeout" {
		t.Fatalf("timeout: %v", err)
	}
	down, _ := NewWaveyAPI("http://127.0.0.1:9", testKey, testSecret, WithTimeout(2*time.Second))
	_, err = down.Projects.List(ctx, nil)
	if !errors.As(err, &ae) || (ae.Code != "network_error" && ae.Code != "timeout") || ae.Status != 0 {
		t.Fatalf("network: %v", err)
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err = api.Projects.Get(cancelled, "slow"); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled: %v", err)
	}
}

func TestScaleWaitUsageMetrics(t *testing.T) {
	f, api, _ := newFake(t)
	ctx := context.Background()
	res, err := api.Clouds.Scale(ctx, "cld_1", "us-east", 3)
	if err != nil {
		t.Fatal(err)
	}
	if b := f.log[len(f.log)-1].Body; b["region"] != "us-east" || b["edges"] != float64(3) {
		t.Fatal(b)
	}
	var seen []string
	job, err := api.Clouds.WaitForJob(ctx, "cld_1", res.Job.ID, WaitOptions{Interval: 5 * time.Millisecond, OnProgress: func(j *Job) { seen = append(seen, j.Status) }})
	if err != nil || job.Status != "succeeded" || strings.Join(seen, ",") != "running,running,succeeded" {
		t.Fatal(job, err, seen)
	}
	if _, err := api.Usage.Get(ctx, &UsageQuery{From: "2026-11-01", Group: "region"}); err != nil {
		t.Fatal(err)
	}
	if q := f.log[len(f.log)-1].Query; q != "from=2026-11-01&group=region" {
		t.Fatal(q)
	}
	m, err := api.Clouds.Metrics(ctx, "cld_1", MetricsQuery{Series: []string{"listeners", "p99"}, From: 1})
	if err != nil {
		t.Fatal(err)
	}
	if q := f.log[len(f.log)-1].Query; q != "from=1&series=listeners%2Cp99" {
		t.Fatal(q)
	}
	if len(m.Series) != 1 || *m.Series[0].Points[0][1] != 5 || m.Series[0].Points[1][1] != nil {
		t.Fatalf("%+v", m.Series)
	}
}

func TestWave2CloudAndStreamCalls(t *testing.T) {
	f, api, _ := newFake(t)
	ctx := context.Background()
	last := func() logged { return f.log[len(f.log)-1] }
	maxUSD := 2.0
	up, err := api.Clouds.Update(ctx, "cld_1", CloudUpdateRequest{Caps: &CapsPatch{MaxHourlyUSD: &maxUSD}})
	if err != nil || up.ID != "cld_1" || up.Job == nil || up.Job.ID != "job_p" {
		t.Fatal(up, err)
	}
	if l := last(); l.Method != "PATCH" || l.Body["caps"].(map[string]any)["max_hourly_usd"] != 2.0 || len(l.Body["caps"].(map[string]any)) != 1 {
		t.Fatal(l)
	}
	wd, err := api.Clouds.Watchdog(ctx, "cld_1", 2.5)
	if err != nil || last().Body["hours"] != 2.5 || wd.WatchdogDeadlineSource == nil || *wd.WatchdogDeadlineSource != "requested" {
		t.Fatal(wd, err)
	}
	if _, err := api.Clouds.ScaleRegions(ctx, "cld_1", []ScaleTarget{{"us-east", 3}, {"gb-lon", 2}}); err != nil {
		t.Fatal(err)
	}
	if rs := last().Body["regions"].([]any); len(rs) != 2 || rs[1].(map[string]any)["region"] != "gb-lon" {
		t.Fatal(last())
	}
	jobs, err := api.Clouds.ProjectJobs(ctx, &ProjectJobsQuery{Status: "active,failed", RunID: "wv12345678", Cloud: "main"})
	if err != nil || len(jobs.Items) != 1 || jobs.Items[0].CloudName != "main" || *jobs.Items[0].RunID != "wv12345678" {
		t.Fatal(jobs, err)
	}
	if q := last().Query; q != "cloud=main&run_id=wv12345678&status=active%2Cfailed" {
		t.Fatal(q)
	}
	if j, err := api.Clouds.ProjectJob(ctx, "job_9"); err != nil || j.ID != "job_9" || j.CloudName != "main" {
		t.Fatal(j, err)
	}
	m, err := api.Streams.Metrics(ctx, "main", MetricsQuery{Series: []string{"listeners", "p99"}, From: 1})
	if err != nil || m.CloudID != nil || *m.HostedRegion != "us-east" || m.WindowS != 1800 {
		t.Fatal(m, err)
	}
	if q := last().Query; q != "from=1&series=listeners%2Cp99" {
		t.Fatal(q)
	}
	if p, err := api.Clouds.Project(ctx); err != nil || p != "prj_1" {
		t.Fatal(p, err)
	}
}

func TestWave3Calls(t *testing.T) {
	f, api, _ := newFake(t)
	ctx := context.Background()
	last := func() logged { f.mu.Lock(); defer f.mu.Unlock(); return f.log[len(f.log)-1] }
	q, err := api.Projects.Quota(ctx)
	if err != nil || q.Scope != "hosted" || q.Limits.MaxConcurrentListeners != 50 || q.Usage.PublishMinutesToday != 12.5 || q.CloudCaps == nil || q.CloudCaps.MaxNodes != 40 {
		t.Fatal(q, err)
	}
	if q.Overrides.MaxConcurrentListeners == nil || *q.Overrides.MaxConcurrentListeners != 50 || q.Overrides.MaxStreams != nil || q.Plan.ID != "preview" || q.Plan.MaxStreams != 10 {
		t.Fatal(q.Overrides, q.Plan)
	}
	jobs, err := api.Clouds.Jobs(ctx, "cld_1", &JobsQuery{RunID: "wv12345678", Status: "active"})
	if err != nil || len(jobs.Items) != 1 {
		t.Fatal(jobs, err)
	}
	if q := last().Query; q != "run_id=wv12345678&status=active" {
		t.Fatal(q)
	}
	m, err := api.Streams.Metrics(ctx, "main", MetricsQuery{StallSeries: []string{"underruns", "stall_ms"}})
	if q := last().Query; q != "stall_series=underruns%2Cstall_ms" {
		t.Fatal(q)
	}
	if err != nil || m.Stalls == nil || m.Stalls.ListenersStalled != 2 || *m.Stalls.StallMS != 80 || *m.Stalls.StallMSUnderruns != 2 || len(m.StallSeries) != 1 || *m.StallSeries[0].Points[0][1] != 80 {
		t.Fatal(m, err)
	}
	if err != nil || m.Latest == nil || *m.Latest.P50 != 52 || m.Latest.P99 != nil || m.Latest.Listeners != 1 || m.Series[0].Scope != "stream" || m.Series[0].StreamID != "str_1" {
		t.Fatal(m, err)
	}
}

func TestWave4Calls(t *testing.T) {
	f, api, _ := newFake(t)
	ctx := context.Background()
	last := func() logged { f.mu.Lock(); defer f.mu.Unlock(); return f.log[len(f.log)-1] }
	l, err := api.Streams.Listeners(ctx, "main", &StreamListenersOptions{Stalls: true})
	if q := last().Query; q != "stalls=true" {
		t.Fatal(q)
	}
	if err != nil || l.Stalls == nil || l.Stalls.ListenersStalled != 1 || *l.Stalls.StallMS != 80 {
		t.Fatal(l, err)
	}
	if _, err := api.Streams.Listeners(ctx, "main", &StreamListenersOptions{Region: "us-east"}); err != nil || last().Query != "region=us-east" {
		t.Fatal(last().Query, err)
	}
	// A refusal without a reason: refused, no reason.
	c, err := api.Clouds.Watchdog(ctx, "cld_1", 3)
	if err != nil || !c.WatchdogRefused || c.WatchdogRefusalReason != nil || c.WatchdogAgentDeadline == nil || *c.WatchdogAgentDeadline != "2026-11-26T17:00:00.000Z" {
		t.Fatal(c, err)
	}
	// A cloud's own jobs name the cloud; the project list keeps its own CloudName.
	jobs, err := api.Clouds.Jobs(ctx, "cld_1", nil)
	if err != nil || len(jobs.Items) != 1 || jobs.Items[0].CloudName != "main" {
		t.Fatal(jobs, err)
	}
	pj, err := api.Clouds.ProjectJobs(ctx, nil)
	if err != nil || len(pj.Items) != 1 || pj.Items[0].CloudName != "main" {
		t.Fatal(pj, err)
	}
}

func TestWave5Calls(t *testing.T) {
	f, api, _ := newFake(t)
	ctx := context.Background()
	last := func() logged { f.mu.Lock(); defer f.mu.Unlock(); return f.log[len(f.log)-1] }
	// A job's own events since a time (ms or ISO).
	ev, err := api.Clouds.Events(ctx, "cld_1", &EventsQuery{JobID: "job_7", Since: "1764176400000"})
	if err != nil || len(ev.Items) != 1 || !strings.Contains(string(ev.Items[0].Data), `"job_id":"job_7"`) {
		t.Fatal(ev, err)
	}
	if q := last().Query; q != "job_id=job_7&since=1764176400000" {
		t.Fatal(q)
	}
	// 8.1: the agent's limit on the cloud.
	c, err := api.Clouds.Get(ctx, "cld_2")
	if err != nil || c.WatchdogRefusalMaxHours == nil || *c.WatchdogRefusalMaxHours != 4 || c.AgentMaxWatchdogHours == nil || *c.AgentMaxWatchdogHours != 4 {
		t.Fatal(c, err)
	}
	// 8.5: the cloud's own stalls.
	m, err := api.Clouds.Metrics(ctx, "cld_1", MetricsQuery{Series: []string{"listeners"}})
	if err != nil || m.Stalls == nil || m.Stalls.Listeners != 4 || m.Stalls.ListenersStalled != 3 || *m.Stalls.StallMS != 179 {
		t.Fatal(m, err)
	}
}

func TestWave6Calls(t *testing.T) {
	f, api, _ := newFake(t)
	ctx := context.Background()
	last := func() logged { f.mu.Lock(); defer f.mu.Unlock(); return f.log[len(f.log)-1] }
	// 9.5: until on cloud events.
	if _, err := api.Clouds.Events(ctx, "cld_1", &EventsQuery{JobID: "job_7", Since: "1764176400000", Until: "1764176405123"}); err != nil || last().Query != "job_id=job_7&since=1764176400000&until=1764176405123" {
		t.Fatal(last().Query, err)
	}
	// 9.8: the project's events of a job, with the cloud's name.
	pe, err := api.Clouds.ProjectEvents(ctx, &ProjectEventsQuery{EventsQuery: EventsQuery{JobID: "job_7", Since: "1764176400000", Until: "1764176405123"}, Cloud: "main"})
	if err != nil || len(pe.Items) != 1 || pe.Items[0].CloudName == nil || *pe.Items[0].CloudName != "main" || pe.Items[0].Kind != "scale_up" {
		t.Fatal(pe, err)
	}
	if q := last().Query; q != "cloud=main&job_id=job_7&since=1764176400000&until=1764176405123" {
		t.Fatal(q)
	}
	// 9.1: the cloud's stalls per region.
	m, err := api.Clouds.Metrics(ctx, "cld_1", MetricsQuery{Series: []string{"listeners"}})
	if err != nil || len(m.StallsByRegion) != 1 || m.StallsByRegion[0].Region != "gb-lon" || m.StallsByRegion[0].Listeners != 1 || m.StallsByRegion[0].StallMS != nil {
		t.Fatal(m, err)
	}
	// 9.2: NoSeries sends an empty series=; without it an empty Series sends none (the default).
	if _, err := api.Clouds.Metrics(ctx, "cld_1", MetricsQuery{NoSeries: true}); err != nil || last().Query != "series=" {
		t.Fatal(last().Query, err)
	}
	if _, err := api.Clouds.Metrics(ctx, "cld_1", MetricsQuery{}); err != nil || last().Query != "" {
		t.Fatal(last().Query, err)
	}
}

func TestWave7Calls(t *testing.T) {
	f, api, _ := newFake(t)
	ctx := context.Background()
	last := func() logged { f.mu.Lock(); defer f.mu.Unlock(); return f.log[len(f.log)-1] }
	// 10.2: a stream's stalls per region, on its metrics and on its listener list.
	sm, err := api.Streams.Metrics(ctx, "main", MetricsQuery{NoSeries: true})
	if err != nil || len(sm.StallsByRegion) != 1 || sm.StallsByRegion[0].Region != "us-east" || sm.StallsByRegion[0].Listeners != 2 || *sm.StallsByRegion[0].StallMS != 80 {
		t.Fatal(sm, err)
	}
	sl, err := api.Streams.Listeners(ctx, "main", &StreamListenersOptions{Stalls: true})
	if err != nil || len(sl.StallsByRegion) != 1 || sl.StallsByRegion[0].Region != "gb-lon" || sl.StallsByRegion[0].StallMS != nil {
		t.Fatal(sl, err)
	}
	// 10.4: the cloud's agent's name.
	c, err := api.Clouds.Get(ctx, "cld_2")
	if err != nil || c.AgentName == nil || *c.AgentName != "operator" {
		t.Fatal(c, err)
	}
	// 10.6: a deploy check: what it would run, or the deploy's own refusal.
	dc, err := api.Clouds.DeployCheck(ctx, "cld_1", DeployRequest{WatchdogHours: 3})
	if err != nil || !dc.OK || dc.WatchdogHours != 3 || dc.Kit.ID != "kit_1" || len(dc.StreamsToPlace) != 1 || dc.StreamsToPlace[0] != "str_9" {
		t.Fatal(dc, err)
	}
	if q := last(); q.Method != "POST" || q.Path != "/v1/projects/prj_1/clouds/cld_1/deploy/check" {
		t.Fatal(q)
	}
	_, err = api.Clouds.DeployCheck(ctx, "cld_1", DeployRequest{WatchdogHours: 5})
	var ae *APIError
	if !errors.As(err, &ae) || ae.Status != 400 || ae.Code != "invalid_body" || !strings.Contains(string(ae.Details), `"beyond_agent_limit"`) {
		t.Fatal(err)
	}
}

func TestWave8Calls(t *testing.T) {
	_, api, _ := newFake(t)
	ctx := context.Background()
	// 11.1: a revoked agent on the cloud, its limit nil; an older API's cloud leaves AgentRevoked nil.
	c, err := api.Clouds.Get(ctx, "cld_3")
	if err != nil || c.AgentRevoked == nil || !*c.AgentRevoked || c.AgentRevokedAt == nil || c.AgentMaxWatchdogHours != nil || *c.AgentName != "operator" {
		t.Fatal(c, err)
	}
	old, err := api.Clouds.Get(ctx, "cld_2")
	if err != nil || old.AgentRevoked != nil || old.AgentRevokedAt != nil {
		t.Fatal(old, err)
	}
	// 11.2: the "no route" 404, by details.reason (wave 8) or an older API's message; not a missing stream.
	for ref, want := range map[string]bool{"later-route": true, "older-route": true, "no such": false} {
		_, err := api.Streams.Get(ctx, ref)
		var ae *APIError
		if !errors.As(err, &ae) || ae.Status != 404 || ae.IsNoRoute() != want {
			t.Fatal(ref, err)
		}
	}
	// 11.3: the streams a deploy would place, named.
	dc, err := api.Clouds.DeployCheck(ctx, "cld_1", DeployRequest{WatchdogHours: 3})
	if err != nil || len(dc.StreamsToPlaceNamed) != 1 || dc.StreamsToPlaceNamed[0] != (DeployCheckStream{ID: "str_9", Name: "talkback"}) || dc.StreamsToPlace[0] != "str_9" {
		t.Fatal(dc, err)
	}
	// 11.4: whoami.
	who, err := api.Whoami(ctx)
	if err != nil || who.Kind != "admin_token" || who.Project == nil || who.Project.Slug != "radio" || who.Cloud == nil || *who.Cloud != (WhoamiCloud{ID: "cld_1", Name: "main", Manage: true}) ||
		who.Grants == nil || who.Grants.Cloud == nil || who.Grants.Cloud.ID != "cld_1" || who.User != nil || *who.Subject != "server-sdk" || who.ExpiresAt == "" {
		t.Fatal(who, err)
	}
	// 11.7: a connection's managed agent and its limit.
	ca, err := api.Clouds.ConnectionAgent(ctx, "lnc_1")
	if err != nil || !ca.Usable || ca.AgentID != "agt_m" || ca.MaxWatchdogHours == nil || *ca.MaxWatchdogHours != 3 || ca.AgentRevoked {
		t.Fatal(ca, err)
	}
	// 11.8: pauses now in a stream's latest.
	sm, err := api.Streams.Metrics(ctx, "main", MetricsQuery{NoSeries: true})
	if err != nil || sm.Latest == nil || sm.Latest.QoEListeners == nil || *sm.Latest.QoEListeners != 3 || *sm.Latest.UnderrunsPerMin != 3 || sm.Latest.StallMSPerMin != nil || *sm.Latest.StallMSListeners != 0 {
		t.Fatal(sm, err)
	}
}

func TestWave9Calls(t *testing.T) {
	_, api, url := newFake(t)
	ctx := context.Background()
	// 12.1: a refusal for a gone agent; the read before a mark-down; the owner's mark-down (a user login).
	_, err := api.Clouds.Teardown(ctx, "cld_gone", "main")
	var ae *APIError
	if !errors.As(err, &ae) || ae.Status != 409 || ae.AgentGone() != "agent_revoked" || ae.IsNoRoute() {
		t.Fatal(err)
	}
	_, err = api.Streams.Get(ctx, "no such")
	if !errors.As(err, &ae) || ae.AgentGone() != "" {
		t.Fatal(err)
	}
	info, err := api.Clouds.MarkDownInfo(ctx, "cld_1")
	if err != nil || info.AgentGone == nil || *info.AgentGone != "agent_revoked" || info.MarkDownBy != "owner" || !info.OwnerMarkDown.Allowed || info.Cleanup == nil ||
		info.Cleanup.RunTag != "needletail-small-mesh-wv12345678" || info.Cleanup.FirewallLabel != "ntsm-wv12345678" || info.Cleanup.VLANLabels[0] != "ntsm-wv12345678-us-east" {
		t.Fatal(info, err)
	}
	// 12.2: a move in the cloud update; LeaveConnection sends null, otherwise nothing is sent for it.
	for _, tc := range []struct {
		req      CloudUpdateRequest
		wantConn bool
	}{{CloudUpdateRequest{AgentID: "agt_2"}, false}, {CloudUpdateRequest{AgentID: "agt_1", LeaveConnection: true}, true}, {CloudUpdateRequest{LinodeConnectionID: "lnc_2"}, true}} {
		raw, _ := json.Marshal(tc.req)
		var m map[string]any
		_ = json.Unmarshal(raw, &m)
		if _, ok := m["linode_connection_id"]; ok != tc.wantConn {
			t.Fatal(string(raw))
		}
		if tc.req.LeaveConnection && m["linode_connection_id"] != nil {
			t.Fatal(string(raw))
		}
		up, err := api.Clouds.Update(ctx, "cld_4", tc.req)
		if err != nil || up.ID != "cld_4" {
			t.Fatal(up, err)
		}
	}
	// 12.6: IsNoRoute needs the 404; the same body under another status is not "no route".
	_, err = api.Streams.Get(ctx, "proxy-route")
	if !errors.As(err, &ae) || ae.Status != 502 || ae.IsNoRoute() {
		t.Fatal(err)
	}
	// 12.4: why a connection is not usable.
	if ca, err := api.Clouds.ConnectionAgent(ctx, "lnc_1"); err != nil || ca.UnusableReason != nil {
		t.Fatal(ca, err)
	}
	if ca, err := api.Clouds.ConnectionAgent(ctx, "lnc_2"); err != nil || ca.Usable || ca.UnusableReason == nil || *ca.UnusableReason != "agent_revoked" {
		t.Fatal(ca, err)
	}
	user, err := NewWaveyAPI(url, "", "", WithToken("wvp_personal"), WithProject("prj_1"))
	if err != nil {
		t.Fatal(err)
	}
	md, err := user.Clouds.MarkDown(ctx, "cld_1", "swept by the run tag")
	if err != nil || md.Status != "down" || md.MarkedDown == nil || *md.MarkedDown.RunID != "wv12345678" || md.MarkedDown.ByRole != "owner" || md.MarkedDown.InstancesVerifiedByWavey ||
		md.MarkedDown.RemovedByWavey[0] != "dns: *.wv12345678.ntc.wavey.io" {
		t.Fatal(md, err)
	}
}

func TestWave10Calls(t *testing.T) {
	_, api, _ := newFake(t)
	ctx := context.Background()
	// 13.1: the agent's sweep for the owner, a dry run and the --yes form.
	info, err := api.Clouds.MarkDownInfo(ctx, "cld_1")
	if err != nil || info.Cleanup == nil || info.Cleanup.SweepCommand == nil || *info.Cleanup.SweepCommand != "wavey-agent sweep --run wv12345678" ||
		info.Cleanup.SweepDeleteCommand == nil || *info.Cleanup.SweepDeleteCommand != "wavey-agent sweep --run wv12345678 --yes" {
		t.Fatal(info, err)
	}
	// 13.2: what to do next, in the 409 and in the read.
	if info.NextAction == nil || *info.NextAction != "mark_down" {
		t.Fatal(info)
	}
	_, err = api.Clouds.Teardown(ctx, "cld_gone", "main")
	var ae *APIError
	if !errors.As(err, &ae) || ae.AgentGoneNextAction() != "mark_down" {
		t.Fatal(err)
	}
	_, err = api.Streams.Get(ctx, "no such")
	if !errors.As(err, &ae) || ae.AgentGoneNextAction() != "" {
		t.Fatal(err)
	}
	// 13.3: the steps with their kinds.
	sd := info.Cleanup.StepsDetail
	if len(sd) != 2 || sd[0].Kind != "command" || len(sd[0].Commands) != 2 || sd[0].Commands[1] != "wavey-agent sweep --run wv12345678 --yes" ||
		sd[1].Kind != "api" || sd[1].Method != "POST" || sd[1].Path != "/v1/projects/prj_1/clouds/cld_1/mark-down" {
		t.Fatal(sd)
	}
}

func TestBearerAndProjectOption(t *testing.T) {
	f, _, url := newFake(t)
	api, err := NewWaveyAPI(url, "", "", WithToken("wvp_personal"), WithProject("prj_1"))
	if err != nil || api.Transport.AuthKind() != "bearer" {
		t.Fatal(err)
	}
	if _, err := api.Streams.Create(context.Background(), StreamCreateRequest{Name: "main"}); err != nil {
		t.Fatal(err)
	}
	for _, l := range f.log {
		if l.Path == "/v1/projects" {
			t.Fatal("looked up a project despite WithProject")
		}
	}
	if _, err := api.Webhooks.Create(context.Background(), WebhookCreateRequest{URL: "https://x.test"}); err == nil {
		t.Fatal("webhook without key accepted for a bearer client")
	}
}

func TestHelpers(t *testing.T) {
	p, err := BuildPath("/v1/projects/{project}/streams/{stream}", map[string]string{"project": "p", "stream": "a b/c!"})
	if err != nil || p != "/v1/projects/p/streams/a%20b%2Fc!" {
		t.Fatal(p, err)
	}
	for _, bad := range []string{"", ".", ".."} {
		if _, err := BuildPath("/v1/projects/{project}", map[string]string{"project": bad}); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
	if _, err := NewTransport("http://x.test", testKey, ""); err == nil {
		t.Fatal("key without secret accepted")
	}
	if _, err := NewTransport("ftp://x.test", testKey, testSecret); err == nil {
		t.Fatal("ftp accepted")
	}
	clear := StreamUpdateRequest{CloudID: new(string)}
	raw, _ := json.Marshal(clear)
	if string(raw) != `{"cloud_id":null}` {
		t.Fatal(string(raw))
	}
	tr, _ := NewTransport("http://x.test", testKey, testSecret)
	a, _ := tr.authorization()
	b, _ := tr.authorization()
	if a != b {
		t.Fatal("admin token not reused")
	}
}
