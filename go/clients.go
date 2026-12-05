package wavey

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"time"
)

// base holds the transport and resolves the project for every service client.
type base struct {
	t      *Transport
	shared *projectCache
}

type projectCache struct {
	mu       sync.Mutex
	resolved string
}

// projectID returns the transport's project (WithProject), else the only
// project the credentials can see (an API key belongs to exactly one).
func (b *base) projectID(ctx context.Context) (string, error) {
	if b.t.Project != "" {
		return b.t.Project, nil
	}
	if b.shared == nil {
		b.shared = &projectCache{}
	}
	pc := b.shared
	pc.mu.Lock()
	defer pc.mu.Unlock()
	if pc.resolved != "" {
		return pc.resolved, nil
	}
	var list List[Project]
	if err := b.t.Call(ctx, "projectList", nil, Query{"limit": "2"}, nil, &list); err != nil {
		return "", err
	}
	switch len(list.Items) {
	case 1:
		pc.resolved = list.Items[0].ID
		return pc.resolved, nil
	case 0:
		return "", &APIError{Code: "project_required", Message: "these credentials see no project"}
	default:
		return "", &APIError{Code: "project_required", Message: "these credentials see several projects: use WithProject"}
	}
}

// Project returns the project the client acts on: the transport's
// (WithProject), else the only project the credentials can see (cached).
// For callers of Transport.Call that want the same resolution.
func (b *base) Project(ctx context.Context) (string, error) {
	return b.projectID(ctx)
}

func (b *base) call(ctx context.Context, name string, params map[string]string, q Query, body, out any) error {
	if params == nil {
		params = map[string]string{}
	}
	if strings.Contains(Endpoints[name].Path, "{project}") && params["project"] == "" {
		p, err := b.projectID(ctx)
		if err != nil {
			return err
		}
		params["project"] = p
	}
	return b.t.Call(ctx, name, params, q, body, out)
}

func clientTransport(rawURL, apiKey, apiSecret string, opts []Option) (*Transport, error) {
	return NewTransport(rawURL, apiKey, apiSecret, opts...)
}

// ---- projects ----

// ProjectClient manages projects and their API keys. Creating projects and
// keys needs a user (a personal token, WithToken), not an API key.
type ProjectClient struct{ base }

// NewProjectClient makes a ProjectClient; empty arguments fall back to the environment.
func NewProjectClient(rawURL, apiKey, apiSecret string, opts ...Option) (*ProjectClient, error) {
	t, err := clientTransport(rawURL, apiKey, apiSecret, opts)
	if err != nil {
		return nil, err
	}
	return &ProjectClient{base{t: t, shared: &projectCache{}}}, nil
}

func (c *ProjectClient) List(ctx context.Context, o *ListOptions) (*List[Project], error) {
	var out List[Project]
	return &out, c.t.Call(ctx, "projectList", nil, o.query(), nil, &out)
}

// Get returns the client's project (or project, when not empty).
func (c *ProjectClient) Get(ctx context.Context, project string) (*Project, error) {
	var out Project
	return &out, c.call(ctx, "projectGet", map[string]string{"project": project}, nil, nil, &out)
}

func (c *ProjectClient) Create(ctx context.Context, req ProjectCreateRequest) (*Project, error) {
	var out Project
	return &out, c.t.Call(ctx, "projectCreate", nil, nil, req, &out)
}

func (c *ProjectClient) Update(ctx context.Context, project string, req ProjectUpdateRequest) (*Project, error) {
	var out Project
	return &out, c.t.Call(ctx, "projectUpdate", map[string]string{"project": project}, nil, req, &out)
}

func (c *ProjectClient) Delete(ctx context.Context, project string) (*Deleted, error) {
	var out Deleted
	return &out, c.t.Call(ctx, "projectDelete", map[string]string{"project": project}, nil, nil, &out)
}

func (c *ProjectClient) ListKeys(ctx context.Context, o *ListOptions) (*List[APIKey], error) {
	var out List[APIKey]
	return &out, c.call(ctx, "keyList", nil, o.query(), nil, &out)
}

// CreateKey creates an API key; the secret in the answer is shown once.
func (c *ProjectClient) CreateKey(ctx context.Context, name string) (*APIKeyCreateResponse, error) {
	var out APIKeyCreateResponse
	return &out, c.call(ctx, "keyCreate", nil, nil, map[string]string{"name": name}, &out)
}

// RevokeKey revokes a key: tokens it signed stop verifying.
func (c *ProjectClient) RevokeKey(ctx context.Context, key string) (*Deleted, error) {
	var out Deleted
	return &out, c.call(ctx, "keyDelete", map[string]string{"key": key}, nil, nil, &out)
}

// Quota returns the project's plan, quotas and use of them, with CloudCaps.
func (c *ProjectClient) Quota(ctx context.Context) (*QuotaResponse, error) {
	var out QuotaResponse
	return &out, c.call(ctx, "quotaGet", nil, nil, nil, &out)
}

// MintToken has the API mint a token (for testing). Servers normally sign locally with AccessToken.
func (c *ProjectClient) MintToken(ctx context.Context, req TokenCreateRequest) (*TokenCreateResponse, error) {
	var out TokenCreateResponse
	return &out, c.call(ctx, "tokenCreate", nil, nil, req, &out)
}

// ---- streams ----

// StreamClient manages streams: one publisher, many listeners. stream
// arguments take the id or the name.
type StreamClient struct{ base }

// NewStreamClient makes a StreamClient; empty arguments fall back to the environment.
func NewStreamClient(rawURL, apiKey, apiSecret string, opts ...Option) (*StreamClient, error) {
	t, err := clientTransport(rawURL, apiKey, apiSecret, opts)
	if err != nil {
		return nil, err
	}
	return &StreamClient{base{t: t, shared: &projectCache{}}}, nil
}

func (c *StreamClient) List(ctx context.Context, o *StreamListOptions) (*List[Stream], error) {
	q := Query{}
	if o != nil {
		q = o.ListOptions.query()
		q.set("status", o.Status)
		q.set("cloud_id", o.CloudID)
	}
	var out List[Stream]
	return &out, c.call(ctx, "streamList", nil, q, nil, &out)
}

// ListPage is List with only a cursor, for All.
func (c *StreamClient) ListPage(ctx context.Context, cursor string) (*List[Stream], error) {
	return c.List(ctx, &StreamListOptions{ListOptions: ListOptions{Cursor: cursor}})
}

func (c *StreamClient) Create(ctx context.Context, req StreamCreateRequest) (*Stream, error) {
	var out Stream
	return &out, c.call(ctx, "streamCreate", nil, nil, req, &out)
}

func (c *StreamClient) Get(ctx context.Context, stream string) (*Stream, error) {
	var out Stream
	return &out, c.call(ctx, "streamGet", map[string]string{"stream": stream}, nil, nil, &out)
}

func (c *StreamClient) Update(ctx context.Context, stream string, req StreamUpdateRequest) (*Stream, error) {
	var out Stream
	return &out, c.call(ctx, "streamUpdate", map[string]string{"stream": stream}, nil, req, &out)
}

// Delete deletes a stream; the API refuses while it is live.
func (c *StreamClient) Delete(ctx context.Context, stream string) (*Deleted, error) {
	var out Deleted
	return &out, c.call(ctx, "streamDelete", map[string]string{"stream": stream}, nil, nil, &out)
}

// Listeners returns the stream's audience by region and lane, and its sessions.
func (c *StreamClient) Listeners(ctx context.Context, stream string, o *StreamListenersOptions) (*StreamListenersResponse, error) {
	q := Query{}
	if o != nil {
		q = o.ListOptions.query()
		q.set("region", o.Region)
		if o.Active != nil {
			q["active"] = map[bool]string{true: "true", false: "false"}[*o.Active]
		}
		if o.Stalls {
			q["stalls"] = "true"
		}
	}
	var out StreamListenersResponse
	return &out, c.call(ctx, "streamListeners", map[string]string{"stream": stream}, q, nil, &out)
}

// Metrics returns the stream's own listener series (listeners, p50, p99,
// loss, first_audio) for the last 30 minutes, on your cloud or Wavey Cloud.
func (c *StreamClient) Metrics(ctx context.Context, stream string, m MetricsQuery) (*StreamMetricsResponse, error) {
	var out StreamMetricsResponse
	return &out, c.call(ctx, "streamMetrics", map[string]string{"stream": stream}, m.query(), nil, &out)
}

// ---- clouds ----

// CloudClient manages clouds: a Needletail mesh on Linode, hosted by Wavey
// or in your own Linode account (through your wavey-agent). Changes queue a
// job that the agent runs.
type CloudClient struct{ base }

// NewCloudClient makes a CloudClient; empty arguments fall back to the environment.
func NewCloudClient(rawURL, apiKey, apiSecret string, opts ...Option) (*CloudClient, error) {
	t, err := clientTransport(rawURL, apiKey, apiSecret, opts)
	if err != nil {
		return nil, err
	}
	return &CloudClient{base{t: t, shared: &projectCache{}}}, nil
}

func cp(cloud string) map[string]string { return map[string]string{"cloud": cloud} }

func (c *CloudClient) List(ctx context.Context, o *ListOptions) (*List[Cloud], error) {
	var out List[Cloud]
	return &out, c.call(ctx, "cloudList", nil, o.query(), nil, &out)
}

// Create makes a draft; nothing is deployed until Deploy.
func (c *CloudClient) Create(ctx context.Context, req CloudCreateRequest) (*Cloud, error) {
	var out Cloud
	return &out, c.call(ctx, "cloudCreate", nil, nil, req, &out)
}

// ConnectionAgent reads the managed agent of a Linode connection of the project's org and
// its watchdog limit (wave 8), so a deploy's watchdog can be chosen before a cloud on the
// connection exists. Works with an API key; pass the connection id you were given. 404 for
// a connection of another org (and from an older API: APIError.IsNoRoute).
func (c *CloudClient) ConnectionAgent(ctx context.Context, connection string) (*LinodeConnectionAgent, error) {
	var out LinodeConnectionAgent
	return &out, c.call(ctx, "projectLinodeConnectionAgent", map[string]string{"connection": connection}, nil, nil, &out)
}

func (c *CloudClient) Get(ctx context.Context, cloud string) (*Cloud, error) {
	var out Cloud
	return &out, c.call(ctx, "cloudGet", cp(cloud), nil, nil, &out)
}

// Delete deletes a cloud record that is draft, down or failed.
func (c *CloudClient) Delete(ctx context.Context, cloud string) (*Deleted, error) {
	var out Deleted
	return &out, c.call(ctx, "cloudDelete", cp(cloud), nil, nil, &out)
}

func (c *CloudClient) Deploy(ctx context.Context, cloud string, req DeployRequest) (*CloudJobResponse, error) {
	var out CloudJobResponse
	return &out, c.call(ctx, "cloudDeploy", cp(cloud), nil, req, &out)
}

// DeployCheck runs every check of Deploy with the same request and queues nothing (wave
// 7): what the deploy would run, or the *APIError the deploy would answer. An older API
// answers 404 (not_found).
func (c *CloudClient) DeployCheck(ctx context.Context, cloud string, req DeployRequest) (*DeployCheckResponse, error) {
	var out DeployCheckResponse
	return &out, c.call(ctx, "cloudDeployCheck", cp(cloud), nil, req, &out)
}

// Scale sets a region's edge count (within edges_min..edges_max). Scaling down drains first.
func (c *CloudClient) Scale(ctx context.Context, cloud, region string, edges int) (*CloudJobResponse, error) {
	var out CloudJobResponse
	return &out, c.call(ctx, "cloudScale", cp(cloud), nil, map[string]any{"region": region, "edges": edges}, &out)
}

// ScaleRegions sets several regions' edge counts in one job. It needs an
// agent that reports scale_regions; otherwise the API answers 409 conflict
// with details.reason agent_outdated (scale one region at a time with Scale).
func (c *CloudClient) ScaleRegions(ctx context.Context, cloud string, targets []ScaleTarget) (*CloudJobResponse, error) {
	var out CloudJobResponse
	return &out, c.call(ctx, "cloudScale", cp(cloud), nil, map[string]any{"regions": targets}, &out)
}

// RegionPower sleeps (enabled=false, deleting Linodes to save hourly cost) or
// wakes/adds (enabled=true) a non-origin region on a deployed cloud.
func (c *CloudClient) RegionPower(ctx context.Context, cloud, region string, enabled bool) (*CloudJobResponse, error) {
	var out CloudJobResponse
	return &out, c.call(ctx, "cloudRegionPower", map[string]string{"cloud": cloud, "region": region}, nil, map[string]bool{"enabled": enabled}, &out)
}

// Update changes the cloud's caps. The answer carries the policy job queued
// for a deployed cloud's agent (Job nil when none).
func (c *CloudClient) Update(ctx context.Context, cloud string, req CloudUpdateRequest) (*CloudUpdateResponse, error) {
	var out CloudUpdateResponse
	return &out, c.call(ctx, "cloudUpdate", cp(cloud), nil, req, &out)
}

// Watchdog keeps the lab running: its watchdog moves to hours from now
// (0.25 to 6; never earlier, never past Cloud.WatchdogDeadlineMax).
func (c *CloudClient) Watchdog(ctx context.Context, cloud string, hours float64) (*Cloud, error) {
	var out Cloud
	return &out, c.call(ctx, "cloudWatchdog", cp(cloud), nil, map[string]float64{"hours": hours}, &out)
}

// ProjectJobs lists the jobs of every cloud of the project, newest first.
func (c *CloudClient) ProjectJobs(ctx context.Context, j *ProjectJobsQuery) (*List[ProjectJob], error) {
	q := Query{}
	if j != nil {
		q = j.ListOptions.query()
		q.set("cloud", j.Cloud)
		q.set("kind", j.Kind)
		q.set("status", j.Status)
		q.set("run_id", j.RunID)
	}
	var out List[ProjectJob]
	return &out, c.call(ctx, "projectJobs", nil, q, nil, &out)
}

// ProjectJob returns one job of any cloud of the project, with its cloud's name.
func (c *CloudClient) ProjectJob(ctx context.Context, job string) (*ProjectJob, error) {
	var out ProjectJob
	return &out, c.call(ctx, "projectJobGet", map[string]string{"job": job}, nil, nil, &out)
}

// ProjectEvents lists the events of every cloud of the project (and of none), newest
// first, each with its cloud's name (wave 6). A token limited to one cloud gets that
// cloud's events alone (Cloud may only name it, else 403; 403 for any such token before
// wave 7). An API older than wave 6 answers 404 not_found ("no route for ...";
// APIError.IsNoRoute tells it from a missing project): read each cloud's Events there.
func (c *CloudClient) ProjectEvents(ctx context.Context, e *ProjectEventsQuery) (*List[ProjectEvent], error) {
	q := Query{}
	if e != nil {
		q = e.ListOptions.query()
		q.set("cloud", e.Cloud)
		q.set("kind", e.Kind)
		q.set("severity", e.Severity)
		q.set("since", e.Since)
		q.set("until", e.Until)
		q.set("job_id", e.JobID)
	}
	var out List[ProjectEvent]
	return &out, c.call(ctx, "projectEvents", nil, q, nil, &out)
}

// Upgrade rolls the cloud to a kit, tier by tier; tier may be "".
func (c *CloudClient) Upgrade(ctx context.Context, cloud, kit, tier string) (*CloudJobResponse, error) {
	body := map[string]string{"kit": kit}
	if tier != "" {
		body["tier"] = tier
	}
	var out CloudJobResponse
	return &out, c.call(ctx, "cloudUpgrade", cp(cloud), nil, body, &out)
}

// Teardown tears the cloud down; confirm must equal the cloud's name. A cloud whose agent is
// revoked or missing is refused (wave 9): 409 conflict, APIError.AgentGone tells it apart;
// then MarkDownInfo and MarkDown.
func (c *CloudClient) Teardown(ctx context.Context, cloud, confirm string) (*CloudJobResponse, error) {
	var out CloudJobResponse
	return &out, c.call(ctx, "cloudTeardown", cp(cloud), nil, map[string]string{"confirm": confirm}, &out)
}

// MarkDownInfo reads who may mark the cloud down once its agent is gone and what to remove in
// the Linode account first (wave 9). Writes nothing; 404 from an older API (IsNoRoute).
func (c *CloudClient) MarkDownInfo(ctx context.Context, cloud string) (*CloudMarkDownInfo, error) {
	var out CloudMarkDownInfo
	return &out, c.call(ctx, "cloudMarkDownInfo", cp(cloud), nil, nil, &out)
}

// MarkDown is the owner's mark-down (wave 9) of a byo cloud on the org's own agent once that
// agent is revoked or gone and its instances were removed in the org's own Linode account (Wavey
// cannot check; it sends instances_removed: true). Org owners and admins with a user login
// (WithToken and a personal token) only; an API key gets 401.
func (c *CloudClient) MarkDown(ctx context.Context, cloud, reason string) (*CloudMarkDownResponse, error) {
	var out CloudMarkDownResponse
	return &out, c.call(ctx, "cloudMarkDown", cp(cloud), nil, map[string]any{"instances_removed": true, "reason": reason}, &out)
}

func (c *CloudClient) GetCapacity(ctx context.Context, cloud string) (*CapacityResponse, error) {
	var out CapacityResponse
	return &out, c.call(ctx, "capacityGet", cp(cloud), nil, nil, &out)
}

// SetCapacity sets provisioned capacity (the full region list).
func (c *CloudClient) SetCapacity(ctx context.Context, cloud string, regions []RegionCapacity) (*CapacityResponse, error) {
	var out CapacityResponse
	return &out, c.call(ctx, "capacityPut", cp(cloud), nil, map[string]any{"regions": regions}, &out)
}

func (c *CloudClient) GetAutoscale(ctx context.Context, cloud string) (*AutoscaleResponse, error) {
	var out AutoscaleResponse
	return &out, c.call(ctx, "autoscaleGet", cp(cloud), nil, nil, &out)
}

// SetAutoscale sets autoscaling policies (one per region).
func (c *CloudClient) SetAutoscale(ctx context.Context, cloud string, policies []AutoscalePolicy) (*AutoscaleResponse, error) {
	var out AutoscaleResponse
	return &out, c.call(ctx, "autoscalePut", cp(cloud), nil, map[string]any{"policies": policies}, &out)
}

// Live returns the latest snapshot and listener QoE.
func (c *CloudClient) Live(ctx context.Context, cloud string) (*LiveResponse, error) {
	var out LiveResponse
	return &out, c.call(ctx, "cloudLive", cp(cloud), nil, nil, &out)
}

// Status returns the cloud record and its live state.
func (c *CloudClient) Status(ctx context.Context, cloud string) (*CloudStatus, error) {
	cl, err := c.Get(ctx, cloud)
	if err != nil {
		return nil, err
	}
	live, err := c.Live(ctx, cloud)
	if err != nil {
		return nil, err
	}
	return &CloudStatus{Cloud: cl, Live: live}, nil
}

func (m MetricsQuery) query() Query {
	q := Query{}
	q.set("series", strings.Join(m.Series, ","))
	if m.NoSeries && len(m.Series) == 0 {
		q["series"] = ""
	}
	q.set("region", m.Region)
	q.setInt64("from", m.From)
	q.setInt64("to", m.To)
	q.setInt("step", m.Step)
	q.set("stall_series", strings.Join(m.StallSeries, ","))
	return q
}

func (c *CloudClient) Metrics(ctx context.Context, cloud string, m MetricsQuery) (*MetricsResponse, error) {
	var out MetricsResponse
	return &out, c.call(ctx, "cloudMetrics", cp(cloud), m.query(), nil, &out)
}

func (c *CloudClient) Nodes(ctx context.Context, cloud string, o *ListOptions) (*List[CloudNode], error) {
	var out List[CloudNode]
	return &out, c.call(ctx, "cloudNodes", cp(cloud), o.query(), nil, &out)
}

func (c *CloudClient) Events(ctx context.Context, cloud string, e *EventsQuery) (*List[CloudEvent], error) {
	q := Query{}
	if e != nil {
		q = e.ListOptions.query()
		q.set("kind", e.Kind)
		q.set("severity", e.Severity)
		q.set("since", e.Since)
		q.set("until", e.Until)
		q.set("job_id", e.JobID)
	}
	var out List[CloudEvent]
	return &out, c.call(ctx, "cloudEvents", cp(cloud), q, nil, &out)
}

func (c *CloudClient) Logs(ctx context.Context, cloud string, l *LogsQuery) (*LogsResponse, error) {
	q := Query{}
	if l != nil {
		q.set("job", l.Job)
		q.set("node", l.Node)
		q.set("level", l.Level)
		q.setInt64("after", l.After)
		q.setInt("limit", l.Limit)
	}
	var out LogsResponse
	return &out, c.call(ctx, "cloudLogs", cp(cloud), q, nil, &out)
}

// TailLogs follows the log, calling fn with each new line, until ctx is done
// (it then returns nil) or fn returns an error. interval 0 means 2 s.
func (c *CloudClient) TailLogs(ctx context.Context, cloud string, filters LogsQuery, interval time.Duration, fn func(LogLine) error) error {
	if interval <= 0 {
		interval = 2 * time.Second
	}
	last := filters.After
	for {
		q := filters
		q.After = last
		res, err := c.Logs(ctx, cloud, &q)
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		for _, line := range res.Items {
			if last == 0 || line.ID > last {
				if err := fn(line); err != nil {
					return err
				}
			}
		}
		if res.LastID != nil && *res.LastID > last {
			last = *res.LastID
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(interval):
		}
	}
}

func (c *CloudClient) Jobs(ctx context.Context, cloud string, j *JobsQuery) (*List[Job], error) {
	q := Query{}
	if j != nil {
		q = j.ListOptions.query()
		q.set("status", j.Status)
		q.set("kind", j.Kind)
		q.set("run_id", j.RunID)
	}
	var out List[Job]
	return &out, c.call(ctx, "cloudJobs", cp(cloud), q, nil, &out)
}

func (c *CloudClient) Job(ctx context.Context, cloud, job string) (*Job, error) {
	var out Job
	return &out, c.call(ctx, "cloudJobGet", map[string]string{"cloud": cloud, "job": job}, nil, nil, &out)
}

func (c *CloudClient) CancelJob(ctx context.Context, cloud, job string) (*Job, error) {
	var out Job
	return &out, c.call(ctx, "cloudJobCancel", map[string]string{"cloud": cloud, "job": job}, nil, nil, &out)
}

// WaitOptions tunes WaitForJob.
type WaitOptions struct {
	// Interval between polls (default 2 s).
	Interval time.Duration
	// Timeout gives up after this long (default 30 min).
	Timeout time.Duration
	// OnProgress is called when the job's status or progress changes.
	OnProgress func(*Job)
}

// WaitForJob polls a job until it succeeds, fails or is cancelled and
// returns the final job (a failed job is not an error).
func (c *CloudClient) WaitForJob(ctx context.Context, cloud, job string, o WaitOptions) (*Job, error) {
	if o.Interval <= 0 {
		o.Interval = 2 * time.Second
	}
	if o.Timeout <= 0 {
		o.Timeout = 30 * time.Minute
	}
	deadline := time.Now().Add(o.Timeout)
	var lastSeen string
	for {
		j, err := c.Job(ctx, cloud, job)
		if err != nil {
			return nil, err
		}
		seen, _ := json.Marshal([]any{j.Status, j.Progress})
		if string(seen) != lastSeen {
			lastSeen = string(seen)
			if o.OnProgress != nil {
				o.OnProgress(j)
			}
		}
		if j.Terminal() {
			return j, nil
		}
		if time.Now().After(deadline) {
			return nil, &APIError{Code: "timeout", Message: "job " + job + " still " + j.Status + " after waiting"}
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(o.Interval):
		}
	}
}

// ---- usage ----

// UsageClient reads listener-minutes, publish-minutes and GB out, with a
// cost estimate (placeholder rates until Wavey's prices are set).
type UsageClient struct{ base }

// NewUsageClient makes a UsageClient; empty arguments fall back to the environment.
func NewUsageClient(rawURL, apiKey, apiSecret string, opts ...Option) (*UsageClient, error) {
	t, err := clientTransport(rawURL, apiKey, apiSecret, opts)
	if err != nil {
		return nil, err
	}
	return &UsageClient{base{t: t, shared: &projectCache{}}}, nil
}

func (c *UsageClient) Get(ctx context.Context, u *UsageQuery) (*UsageResponse, error) {
	q := Query{}
	if u != nil {
		q.set("from", u.From)
		q.set("to", u.To)
		q.set("group", u.Group)
		q.set("cloud_id", u.CloudID)
	}
	var out UsageResponse
	return &out, c.call(ctx, "usageGet", nil, q, nil, &out)
}

// ---- webhooks ----

// WebhookClient manages webhook endpoints and reads their delivery log. To
// check deliveries on your server, use WebhookReceiver.
type WebhookClient struct{ base }

// NewWebhookClient makes a WebhookClient; empty arguments fall back to the environment.
func NewWebhookClient(rawURL, apiKey, apiSecret string, opts ...Option) (*WebhookClient, error) {
	t, err := clientTransport(rawURL, apiKey, apiSecret, opts)
	if err != nil {
		return nil, err
	}
	return &WebhookClient{base{t: t, shared: &projectCache{}}}, nil
}

func (c *WebhookClient) List(ctx context.Context, o *ListOptions) (*List[WebhookEndpoint], error) {
	var out List[WebhookEndpoint]
	return &out, c.call(ctx, "webhookList", nil, o.query(), nil, &out)
}

// Create adds an endpoint; KeyID defaults to the client's own API key.
func (c *WebhookClient) Create(ctx context.Context, req WebhookCreateRequest) (*WebhookEndpoint, error) {
	if req.KeyID == "" {
		req.KeyID = c.t.APIKey()
	}
	if req.KeyID == "" {
		return nil, errors.New("wavey: KeyID is required (the API key whose secret signs deliveries)")
	}
	var out WebhookEndpoint
	return &out, c.call(ctx, "webhookCreate", nil, nil, req, &out)
}

func (c *WebhookClient) Delete(ctx context.Context, webhook string) (*Deleted, error) {
	var out Deleted
	return &out, c.call(ctx, "webhookDelete", map[string]string{"webhook": webhook}, nil, nil, &out)
}

// Test sends a signed test event now and reports the receiver's answer.
func (c *WebhookClient) Test(ctx context.Context, webhook string) (*WebhookTestResponse, error) {
	var out WebhookTestResponse
	return &out, c.call(ctx, "webhookTest", map[string]string{"webhook": webhook}, nil, nil, &out)
}

func (c *WebhookClient) Deliveries(ctx context.Context, webhook string, o *ListOptions) (*List[WebhookDelivery], error) {
	var out List[WebhookDelivery]
	return &out, c.call(ctx, "webhookDeliveries", map[string]string{"webhook": webhook}, o.query(), nil, &out)
}

// ---- media sessions ----

// MediaClient calls POST /v1/listen and POST /v1/publish using listener/publisher tokens.
type MediaClient struct{ base }

// Listen starts a listener session using a listener access token.
func (c *MediaClient) Listen(ctx context.Context, listenerToken string, req ListenRequest) (*ListenResponse, error) {
	t, err := NewTransport(c.t.URL, "", "", WithToken(listenerToken), WithHTTPClient(c.t.http))
	if err != nil {
		return nil, err
	}
	var out ListenResponse
	return &out, t.Call(ctx, "listen", nil, nil, req, &out)
}

// Publish requests ingest targets and optionally configures which edges/regions to distribute to.
func (c *MediaClient) Publish(ctx context.Context, publisherToken string, req PublishRequest) (*PublishResponse, error) {
	t, err := NewTransport(c.t.URL, "", "", WithToken(publisherToken), WithHTTPClient(c.t.http))
	if err != nil {
		return nil, err
	}
	var out PublishResponse
	return &out, t.Call(ctx, "publish", nil, nil, req, &out)
}

// ---- all together ----

// WaveyAPI holds every service client over one transport (one admin-token cache).
type WaveyAPI struct {
	Transport *Transport
	Projects  *ProjectClient
	Streams   *StreamClient
	Clouds    *CloudClient
	Usage     *UsageClient
	Webhooks  *WebhookClient
	Media     *MediaClient
}

// NewWaveyAPI makes every client; empty arguments fall back to WAVEY_URL,
// WAVEY_API_KEY and WAVEY_API_SECRET.
func NewWaveyAPI(rawURL, apiKey, apiSecret string, opts ...Option) (*WaveyAPI, error) {
	t, err := NewTransport(rawURL, apiKey, apiSecret, opts...)
	if err != nil {
		return nil, err
	}
	return NewWaveyAPIFromTransport(t), nil
}

// NewWaveyAPIFromTransport makes every client over an existing transport.
// The clients share one project lookup.
func NewWaveyAPIFromTransport(t *Transport) *WaveyAPI {
	shared := &projectCache{}
	mk := func() base { return base{t: t, shared: shared} }
	return &WaveyAPI{
		Transport: t,
		Projects:  &ProjectClient{mk()},
		Streams:   &StreamClient{mk()},
		Clouds:    &CloudClient{mk()},
		Usage:     &UsageClient{mk()},
		Webhooks:  &WebhookClient{mk()},
		Media:     &MediaClient{mk()},
	}
}

// Whoami says what the credentials are (GET /v1/whoami, wave 8): for an admin token its
// project, grants, cloud (a token limited to one cloud) and expiry; for a user login, the
// user. Never a secret. An older API answers 404 (APIError.IsNoRoute).
func (a *WaveyAPI) Whoami(ctx context.Context) (*WhoamiResponse, error) {
	var out WhoamiResponse
	return &out, a.Transport.Call(ctx, "whoami", nil, nil, nil, &out)
}
