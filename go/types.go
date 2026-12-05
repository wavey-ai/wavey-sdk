package wavey

import "encoding/json"

// The API's resources, with the JSON field names of the API reference.
// Nested shapes the SDK does not interpret (job parameters and results,
// telemetry snapshots) are kept as json.RawMessage.

// List is one page of a list; pass Next as the cursor for the next page.
type List[T any] struct {
	Items []T     `json:"items"`
	Next  *string `json:"next"`
}

// ListOptions pages through a list.
type ListOptions struct {
	Cursor string
	Limit  int
}

func (o *ListOptions) query() Query {
	q := Query{}
	if o != nil {
		q.set("cursor", o.Cursor)
		q.setInt("limit", o.Limit)
	}
	return q
}

// Deleted is the answer to a delete.
type Deleted struct {
	ID      string `json:"id"`
	Deleted bool   `json:"deleted"`
}

// Project is a project.
type Project struct {
	ID         string  `json:"id"`
	OrgID      string  `json:"org_id"`
	Name       string  `json:"name"`
	Slug       string  `json:"slug"`
	RegionHint *string `json:"region_hint"`
	URL        string  `json:"url"`
	CreatedAt  string  `json:"created_at"`
}

// ProjectCreateRequest creates a project.
type ProjectCreateRequest struct {
	Name       string `json:"name"`
	Slug       string `json:"slug,omitempty"`
	RegionHint string `json:"region_hint,omitempty"`
	OrgID      string `json:"org_id,omitempty"`
}

// ProjectUpdateRequest changes a project.
type ProjectUpdateRequest struct {
	Name       *string `json:"name,omitempty"`
	RegionHint *string `json:"region_hint,omitempty"`
}

// APIKey is an API key (its secret is shown only when created).
type APIKey struct {
	ID         string  `json:"id"`
	ProjectID  string  `json:"project_id"`
	Name       string  `json:"name"`
	CreatedBy  string  `json:"created_by"`
	CreatedAt  string  `json:"created_at"`
	RevokedAt  *string `json:"revoked_at"`
	LastUsedAt *string `json:"last_used_at"`
}

// APIKeyCreateResponse carries the new key and its secret, shown once.
type APIKeyCreateResponse struct {
	Key    APIKey `json:"key"`
	Secret string `json:"secret"`
}

// TokenCreateRequest asks the API to mint a token (for testing).
type TokenCreateRequest struct {
	KeyID    string `json:"key_id,omitempty"`
	Identity string `json:"identity"`
	Name     string `json:"name,omitempty"`
	Metadata string `json:"metadata,omitempty"`
	TTLS     int    `json:"ttl_s,omitempty"`
	Grants   Grants `json:"grants"`
}

// TokenCreateResponse is a token minted by the API.
type TokenCreateResponse struct {
	Token     string `json:"token"`
	Claims    Claims `json:"claims"`
	ExpiresAt string `json:"expires_at"`
}

// Rendition is an extra encoding of a stream.
type Rendition struct {
	Name         string  `json:"name"`
	Codec        string  `json:"codec"`
	FrameUS      int     `json:"frame_us"`
	Bitrate      int     `json:"bitrate"`
	MeshStreamID *string `json:"mesh_stream_id,omitempty"`
}

// Stream is one publisher's programme, heard by many listeners.
type Stream struct {
	ID           string      `json:"id"`
	ProjectID    string      `json:"project_id"`
	Name         string      `json:"name"`
	CloudID      *string     `json:"cloud_id"`
	MeshStreamID *string     `json:"mesh_stream_id"`
	Codec        string      `json:"codec"`
	FrameUS      int         `json:"frame_us"`
	Bitrate      int         `json:"bitrate"`
	Channels     int         `json:"channels"`
	Status       string      `json:"status"`
	Renditions          []Rendition `json:"renditions"`
	Listeners           *int        `json:"listeners,omitempty"`
	DistributionEdges   []string    `json:"distribution_edges,omitempty"`
	DistributionRegions []string    `json:"distribution_regions,omitempty"`
	StartedAt           *string     `json:"started_at"`
	EndedAt             *string     `json:"ended_at"`
	CreatedAt           string      `json:"created_at"`
}

// StreamCreateRequest creates a stream. Codec: opus (default), opus-custom, flac, pcm.
type StreamCreateRequest struct {
	Name                string      `json:"name"`
	CloudID             string      `json:"cloud_id,omitempty"`
	Codec               string      `json:"codec,omitempty"`
	FrameUS             int         `json:"frame_us,omitempty"`
	Bitrate             int         `json:"bitrate,omitempty"`
	Channels            int         `json:"channels,omitempty"`
	DistributionEdges   []string    `json:"distribution_edges,omitempty"`
	DistributionRegions []string    `json:"distribution_regions,omitempty"`
	Renditions          []Rendition `json:"renditions,omitempty"`
}

// StreamUpdateRequest changes a stream. Set CloudID to a pointer to "" to unplace it.
// Set DistributionEdges / DistributionRegions to a pointer to an empty slice to reset to all edges/regions.
type StreamUpdateRequest struct {
	CloudID             *string     `json:"-"`
	Bitrate             int         `json:"bitrate,omitempty"`
	DistributionEdges   *[]string   `json:"-"`
	DistributionRegions *[]string   `json:"-"`
	Renditions          []Rendition `json:"renditions,omitempty"`
}

// MarshalJSON writes cloud_id as null when it points at "", and supports clearing distribution targets.
func (r StreamUpdateRequest) MarshalJSON() ([]byte, error) {
	type plain StreamUpdateRequest
	m := map[string]any{}
	raw, err := json.Marshal(plain(r))
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, err
	}
	if r.CloudID != nil {
		if *r.CloudID == "" {
			m["cloud_id"] = nil
		} else {
			m["cloud_id"] = *r.CloudID
		}
	}
	if r.DistributionEdges != nil {
		if len(*r.DistributionEdges) == 0 {
			m["distribution_edges"] = nil
		} else {
			m["distribution_edges"] = *r.DistributionEdges
		}
	}
	if r.DistributionRegions != nil {
		if len(*r.DistributionRegions) == 0 {
			m["distribution_regions"] = nil
		} else {
			m["distribution_regions"] = *r.DistributionRegions
		}
	}
	return json.Marshal(m)
}

// PublishRequest requests ingest targets and optionally sets which edges/regions to distribute to.
type PublishRequest struct {
	Stream   string   `json:"stream,omitempty"`
	Codec    string   `json:"codec,omitempty"`
	SourceIP string   `json:"source_ip,omitempty"`
	Edges    []string `json:"edges,omitempty"`
	Regions  []string `json:"regions,omitempty"`
}

// IngestTarget is one contributor AEP1 UDP ingest endpoint.
type IngestTarget struct {
	Host   string `json:"host"`
	Port   int    `json:"port"`
	Proto  string `json:"proto"`
	Role   string `json:"role"`
	Region string `json:"region"`
}

// PublishResponse is returned by POST /v1/publish.
type PublishResponse struct {
	MeshStreamID        string         `json:"mesh_stream_id"`
	Ingest              []IngestTarget `json:"ingest"`
	EpochSamples        int            `json:"epoch_samples"`
	Codec               string         `json:"codec"`
	Admitted            string         `json:"admitted"`
	Ready               bool           `json:"ready"`
	RetryAfterS         int            `json:"retry_after_s,omitempty"`
	ExpiresAt           string         `json:"expires_at"`
	DistributionEdges   []string       `json:"distribution_edges,omitempty"`
	DistributionRegions []string       `json:"distribution_regions,omitempty"`
	EdgeTicket          string         `json:"edge_ticket,omitempty"`
}

// ListenRequest starts a listener session on POST /v1/listen.
type ListenRequest struct {
	Lane         string   `json:"lane,omitempty"`
	Stream       string   `json:"stream,omitempty"`
	ExcludeEdges []string `json:"exclude_edges,omitempty"`
	Edges        []string `json:"edges,omitempty"`
	Region       string   `json:"region,omitempty"`
}

// ListenEdge is one ranked edge candidate returned by POST /v1/listen.
type ListenEdge struct {
	Node       string         `json:"node"`
	Region     string         `json:"region"`
	Site       string         `json:"site"`
	DistanceKM *float64       `json:"distance_km"`
	Load       float64        `json:"load"`
	Lanes      map[string]any `json:"lanes"`
}

// ListenResponse is returned by POST /v1/listen.
type ListenResponse struct {
	SessionID      string       `json:"session_id"`
	Edges          []ListenEdge `json:"edges"`
	StatsURL       string       `json:"stats_url"`
	StatsKey       string       `json:"stats_key"`
	StatsIntervalS int          `json:"stats_interval_s"`
	TTLS           int          `json:"ttl_s"`
	ServerTimeMS   int64        `json:"server_time_ms,omitempty"`
	EdgeTicket     string       `json:"edge_ticket,omitempty"`
}

// StreamListOptions filters a stream list.
type StreamListOptions struct {
	ListOptions
	Status  string
	CloudID string
}

// ListenerSession is one listener's session.
type ListenerSession struct {
	ID           string   `json:"id"`
	StreamID     string   `json:"stream_id"`
	Identity     string   `json:"identity"`
	Region       string   `json:"region"`
	Edge         string   `json:"edge"`
	Lane         string   `json:"lane"`
	StartedAt    string   `json:"started_at"`
	EndedAt      *string  `json:"ended_at"`
	LatencyMS    *float64 `json:"latency_ms,omitempty"`
	FirstAudioMS *float64 `json:"first_audio_ms,omitempty"`
	LossPPM      *float64 `json:"loss_ppm,omitempty"`
	Underruns    *int     `json:"underruns,omitempty"`
	// StallMS is the silence while playing since play started, ms (nil from SDKs that do not send it).
	StallMS *float64 `json:"stall_ms,omitempty"`
}

// StreamListenersOptions filters a stream's listeners.
type StreamListenersOptions struct {
	ListOptions
	Region string
	Active *bool
	// Stalls asks for the response's Stalls (the last 30 minutes).
	Stalls bool
}

// StreamListenersResponse is a stream's audience by region and lane.
type StreamListenersResponse struct {
	StreamID string `json:"stream_id"`
	Total    int    `json:"total"`
	ByRegion []struct {
		Region    string `json:"region"`
		Listeners int    `json:"listeners"`
	} `json:"by_region"`
	ByLane []struct {
		Lane      string `json:"lane"`
		Listeners int    `json:"listeners"`
	} `json:"by_lane"`
	Items []ListenerSession `json:"items"`
	Next  *string           `json:"next"`
	// Stalls is set when StreamListenersOptions.Stalls was given.
	Stalls *StallSummary `json:"stalls,omitempty"`
	// StallsByRegion is Stalls per region with a listener of the stream in the span (by
	// region name), sent with Stalls. Wave 7; nil from older APIs.
	StallsByRegion []RegionStallSummary `json:"stalls_by_region,omitempty"`
}

// ContributorSpec places the contributor (and an optional standby).
type ContributorSpec struct {
	Region        string `json:"region"`
	Plan          string `json:"plan"`
	Standby       bool   `json:"standby"`
	StandbyRegion string `json:"standby_region,omitempty"`
}

// RegionCapacity is a region's provisioned capacity.
type RegionCapacity struct {
	Region        string `json:"region"`
	Site          string `json:"site,omitempty"`
	EdgesMin      int    `json:"edges_min"`
	EdgesMax      int    `json:"edges_max"`
	Forwarders    int    `json:"forwarders"`
	EdgePlan      string `json:"edge_plan"`
	ForwarderPlan string `json:"forwarder_plan"`
}

// CloudTopology is a cloud's shape.
type CloudTopology struct {
	Contributor ContributorSpec  `json:"contributor"`
	Regions     []RegionCapacity `json:"regions"`
}

// CloudCaps are the agent's guards on a cloud.
type CloudCaps struct {
	MaxNodes     int     `json:"max_nodes"`
	MaxHourlyUSD float64 `json:"max_hourly_usd"`
}

// PlanLimits are a plan's limits on Wavey Cloud (hosted) streams.
type PlanLimits struct {
	MaxStreams              int     `json:"max_streams"`
	MaxConcurrentListeners  int     `json:"max_concurrent_listeners"`
	MaxPublishMinutesPerDay float64 `json:"max_publish_minutes_per_day"`
}

// Plan is a named set of PlanLimits.
type Plan struct {
	PlanLimits
	ID        string `json:"id"`
	Name      string `json:"name"`
	UpdatedAt string `json:"updated_at"`
}

// QuotaOverrides are staff's per-project overrides; nil falls back to the plan
// (for the cloud caps, to DEFAULT_CAPS).
type QuotaOverrides struct {
	MaxStreams              *int     `json:"max_streams"`
	MaxConcurrentListeners  *int     `json:"max_concurrent_listeners"`
	MaxPublishMinutesPerDay *float64 `json:"max_publish_minutes_per_day"`
	MaxCloudHourlyUSD       *float64 `json:"max_cloud_hourly_usd,omitempty"`
	MaxCloudNodes           *int     `json:"max_cloud_nodes,omitempty"`
}

// QuotaUsage is the project's use of its hosted limits now.
type QuotaUsage struct {
	Streams             int     `json:"streams"`
	ConcurrentListeners int     `json:"concurrent_listeners"`
	PublishMinutesToday float64 `json:"publish_minutes_today"`
}

// QuotaResponse is the project's plan, quotas and use of them. Quotas bound
// Wavey Cloud streams (Scope "hosted"); CloudCaps (nil from older APIs) are the
// highest caps a non-staff user may give one of the project's clouds.
type QuotaResponse struct {
	ProjectID string         `json:"project_id"`
	Plan      Plan           `json:"plan"`
	Overrides QuotaOverrides `json:"overrides"`
	Limits    PlanLimits     `json:"limits"`
	Usage     QuotaUsage     `json:"usage"`
	Scope     string         `json:"scope"`
	CloudCaps *CloudCaps     `json:"cloud_caps,omitempty"`
}

// KitRef is a pinned mesh kit.
type KitRef struct {
	ID         string `json:"id"`
	Needletail string `json:"needletail,omitempty"`
	AvMesh     string `json:"av_mesh,omitempty"`
	AvContrib  string `json:"av_contrib,omitempty"`
	DawNexus   string `json:"daw_nexus,omitempty"`
}

// Cloud is a Needletail mesh on Linode, hosted or in your own account.
type Cloud struct {
	ID        string  `json:"id"`
	ProjectID string  `json:"project_id"`
	Name      string  `json:"name"`
	Kind      string  `json:"kind"`
	Provider  string  `json:"provider"`
	Status    string  `json:"status"`
	AgentID   *string `json:"agent_id"`
	// AgentName is that agent's name, as the deploy's beyond_agent_limit 400 names it (nil with
	// no agent, or from older APIs; a revoked agent is still named). Wave 7.
	AgentName *string `json:"agent_name,omitempty"`
	// AgentRevoked says whether that agent is revoked (nil from APIs before wave 8). While it is
	// true the agent runs no jobs, the API checks no limit for it and AgentMaxWatchdogHours is
	// nil; AgentRevokedAt is when it was revoked. Wave 8.
	AgentRevoked   *bool         `json:"agent_revoked,omitempty"`
	AgentRevokedAt *string       `json:"agent_revoked_at,omitempty"`
	RunID          *string       `json:"run_id"`
	Kit            *KitRef       `json:"kit"`
	Topology       CloudTopology `json:"topology"`
	Caps           CloudCaps     `json:"caps"`
	HourlyUSD      float64       `json:"hourly_usd"`
	HourlyUSDMin   float64       `json:"hourly_usd_min"`
	HourlyUSDMax   float64       `json:"hourly_usd_max"`
	ActiveJobID    *string       `json:"active_job_id"`
	// WatchdogDeadline is when the lab's watchdog tears the run down (nil with no run);
	// WatchdogDeadlineSource says where it comes from: agent, requested or deploy.
	WatchdogDeadline          *string `json:"watchdog_deadline,omitempty"`
	WatchdogDeadlineSource    *string `json:"watchdog_deadline_source,omitempty"`
	WatchdogRequestedDeadline *string `json:"watchdog_requested_deadline,omitempty"`
	// WatchdogDeadlineMax is the latest deadline Watchdog may set (the run's start + 6 h).
	WatchdogDeadlineMax *string `json:"watchdog_deadline_max,omitempty"`
	// WatchdogAgentDeadline is the lab's deadline as the agent last reported it for the run.
	WatchdogAgentDeadline *string `json:"watchdog_agent_deadline,omitempty"`
	// WatchdogRefused is true while the agent's refusal of the current extension stands;
	// WatchdogRefusalReason says why (nil when the agent gave no reason, or with no refusal).
	WatchdogRefused       bool    `json:"watchdog_refused,omitempty"`
	WatchdogRefusalReason *string `json:"watchdog_refusal_reason,omitempty"`
	// WatchdogRefusalMaxHours is the agent's limit in hours beside a beyond_agent_limit refusal (nil otherwise);
	// AgentMaxWatchdogHours is the cloud's agent's own limit (nil when not reported, and since
	// wave 8 nil while the agent is revoked: AgentRevoked). Wave 5.
	WatchdogRefusalMaxHours *float64 `json:"watchdog_refusal_max_hours,omitempty"`
	AgentMaxWatchdogHours   *float64 `json:"agent_max_watchdog_hours,omitempty"`
	// CostSoFarUSD is the run's Linode cost so far (source agent or estimate), as of CostSoFarAsOf.
	CostSoFarUSD    *float64 `json:"cost_so_far_usd,omitempty"`
	CostSoFarSource *string  `json:"cost_so_far_source,omitempty"`
	CostSoFarAsOf   *string  `json:"cost_so_far_as_of,omitempty"`
	CreatedAt       string   `json:"created_at"`
	UpdatedAt       string   `json:"updated_at"`
}

// CapsPatch changes a cloud's caps; nil fields keep their value.
type CapsPatch struct {
	MaxNodes     *int     `json:"max_nodes,omitempty"`
	MaxHourlyUSD *float64 `json:"max_hourly_usd,omitempty"`
}

// CloudUpdateRequest changes a cloud: its caps, and (wave 9) its agent or Linode connection,
// only while it is down or a draft with no run (else 409 with details.reason
// "cloud_not_movable"). LeaveConnection sends linode_connection_id null (with AgentID: off the
// connection, onto the org's own agent).
type CloudUpdateRequest struct {
	Caps               *CapsPatch `json:"caps,omitempty"`
	AgentID            string     `json:"agent_id,omitempty"`
	LinodeConnectionID string     `json:"linode_connection_id,omitempty"`
	LeaveConnection    bool       `json:"-"`
}

// MarshalJSON writes linode_connection_id null when LeaveConnection is set.
func (r CloudUpdateRequest) MarshalJSON() ([]byte, error) {
	type plain CloudUpdateRequest
	if !r.LeaveConnection {
		return json.Marshal(plain(r))
	}
	return json.Marshal(struct {
		plain
		LinodeConnectionID *string `json:"linode_connection_id"`
	}{plain: plain(r)})
}

// CloudUpdateResponse is the cloud after a change, and the policy job queued
// to give a deployed cloud's agent the new caps (nil when none was queued).
type CloudUpdateResponse struct {
	Cloud
	Job *Job `json:"job"`
}

// ScaleTarget is one region's edge count in a scale over several regions.
type ScaleTarget struct {
	Region string `json:"region"`
	Edges  int    `json:"edges"`
}

// CloudCreateRequest creates a draft cloud. Kind: hosted or byo.
type CloudCreateRequest struct {
	Name     string        `json:"name"`
	Kind     string        `json:"kind"`
	AgentID  string        `json:"agent_id,omitempty"`
	Topology CloudTopology `json:"topology"`
	Caps     *CloudCaps    `json:"caps,omitempty"`
}

// DeployRequest deploys a cloud. WatchdogHours (default 4) above the agent's own limit
// (Cloud.AgentMaxWatchdogHours) is refused: 400 invalid_body, details.reason beyond_agent_limit.
type DeployRequest struct {
	Kit           string  `json:"kit,omitempty"`
	WatchdogHours float64 `json:"watchdog_hours,omitempty"`
}

// JobProgress is a job's latest step.
type JobProgress struct {
	Step    string          `json:"step"`
	Message string          `json:"message"`
	Pct     *float64        `json:"pct,omitempty"`
	Nodes   json.RawMessage `json:"nodes,omitempty"`
}

// Job is work the agent runs on a cloud (deploy, scale, upgrade, teardown, ...).
type Job struct {
	ID         string          `json:"id"`
	CloudID    string          `json:"cloud_id"`
	Kind       string          `json:"kind"`
	Params     json.RawMessage `json:"params"`
	Status     string          `json:"status"`
	Progress   *JobProgress    `json:"progress"`
	Result     json.RawMessage `json:"result"`
	CreatedBy  string          `json:"created_by"`
	CreatedAt  string          `json:"created_at"`
	ClaimedAt  *string         `json:"claimed_at"`
	FinishedAt *string         `json:"finished_at"`
	Error      *string         `json:"error"`
	// RunID is the cloud's run when the job was queued (nil for older jobs).
	RunID *string `json:"run_id,omitempty"`
	// CloudName is the cloud's name on a cloud's own job list and job (wave 4; "" from older APIs).
	CloudName string `json:"cloud_name,omitempty"`
}

// ProjectJob is a job in the project-wide list, with its cloud's name.
type ProjectJob struct {
	Job
	CloudName string `json:"cloud_name"`
}

// ProjectJobsQuery filters the project's jobs. Status is one status,
// "active", or several joined with commas; RunID the jobs of one run.
type ProjectJobsQuery struct {
	ListOptions
	Cloud, Kind, Status, RunID string
}

// StreamMetricsResponse is one stream's own listener series (the last 30 minutes).
// CloudID is nil on Wavey Cloud (HostedRegion is set then) or when the stream is on no cloud.
type StreamMetricsResponse struct {
	ProjectID    string         `json:"project_id"`
	StreamID     string         `json:"stream_id"`
	CloudID      *string        `json:"cloud_id"`
	HostedRegion *string        `json:"hosted_region"`
	FromMS       int64          `json:"from_ms"`
	ToMS         int64          `json:"to_ms"`
	StepS        int            `json:"step_s"`
	WindowS      int            `json:"window_s"`
	Series       []MetricSeries `json:"series"`
	// Latest is the stream now (nil from older APIs).
	Latest *StreamMetricsLatest `json:"latest,omitempty"`
	// StallSeries is set when MetricsQuery.StallSeries was given.
	StallSeries []MetricSeries `json:"stall_series,omitempty"`
	// Stalls sums the stream's stalls over the asked range (nil from older APIs).
	Stalls *StallSummary `json:"stalls,omitempty"`
	// StallsByRegion is Stalls per region with a listener of the stream in the span (by
	// region name; with a region, that one alone). Wave 7; nil from older APIs.
	StallsByRegion []RegionStallSummary `json:"stalls_by_region,omitempty"`
}

// StallSummary is one stream's stalls over a span within the last 30 minutes:
// "ListenersStalled of Listeners paused, about StallMS/StallMSUnderruns ms each".
// StallMS and StallMSUnderruns are nil when no listener's SDK reports stall_ms.
type StallSummary struct {
	FromMS           int64    `json:"from_ms"`
	ToMS             int64    `json:"to_ms"`
	Listeners        int      `json:"listeners"`
	ListenersStalled int      `json:"listeners_stalled"`
	Underruns        int      `json:"underruns"`
	StallMS          *float64 `json:"stall_ms"`
	StallMSListeners int      `json:"stall_ms_listeners"`
	StallMSUnderruns *int     `json:"stall_ms_underruns"`
}

// RegionStallSummary is one region's StallSummary (MetricsResponse.StallsByRegion). Every region
// with a listener in the span is listed, also one whose figures equal the whole: with
// listeners in one region only, the list has that one entry, equal to Stalls.
type RegionStallSummary struct {
	Region string `json:"region"`
	StallSummary
}

// StreamMetricsLatest is one stream's figures now, from its own listeners: QoE
// over the last WindowS seconds (nil without beacons) and the listeners that
// beaconed in the last ListenersWindowS seconds.
type StreamMetricsLatest struct {
	P50              *float64 `json:"p50"`
	P99              *float64 `json:"p99"`
	Loss             *float64 `json:"loss"`
	FirstAudio       *float64 `json:"first_audio"`
	WindowS          int      `json:"window_s"`
	Listeners        int      `json:"listeners"`
	ListenersWindowS int      `json:"listeners_window_s"`
	// Paused in the last minute (wave 8; nil from older APIs), as /live's RegionQoe: QoEListeners
	// are the stream's sessions not ended that beaconed in the last WindowS seconds;
	// UnderrunsPerMin and StallMSPerMin their totals per minute (StallMSPerMin nil when no
	// listener's SDK sends stall_ms); StallMSListeners those StallMSPerMin sums.
	QoEListeners     *int     `json:"qoe_listeners,omitempty"`
	UnderrunsPerMin  *float64 `json:"underruns_per_min,omitempty"`
	StallMSPerMin    *float64 `json:"stall_ms_per_min,omitempty"`
	StallMSListeners *int     `json:"stall_ms_listeners,omitempty"`
}

// Terminal reports whether the job has finished (succeeded, failed or cancelled).
func (j *Job) Terminal() bool {
	return j.Status == "succeeded" || j.Status == "failed" || j.Status == "cancelled"
}

// CloudJobResponse is the cloud and the job a change queued.
type CloudJobResponse struct {
	Cloud Cloud `json:"cloud"`
	Job   Job   `json:"job"`
}

// DeployCheckResponse is what a deploy would run (Clouds.DeployCheck, wave 7): the
// watchdog hours (the default resolved), the kit, and the ids of the project's streams
// on no cloud that it would place on this cloud. OK is always true.
type DeployCheckResponse struct {
	OK             bool     `json:"ok"`
	CloudID        string   `json:"cloud_id"`
	WatchdogHours  float64  `json:"watchdog_hours"`
	Kit            KitRef   `json:"kit"`
	StreamsToPlace []string `json:"streams_to_place"`
	// StreamsToPlaceNamed are the same streams with their names, in the same order (wave 8;
	// nil from older APIs: use StreamsToPlace).
	StreamsToPlaceNamed []DeployCheckStream `json:"streams_to_place_named,omitempty"`
}

// WhoamiResponse is what the credentials are (WaveyAPI.Whoami, wave 8). Kind is
// "admin_token", "session" or "personal_token". An admin token has Project, Grants, KeyID
// and Subject, and Cloud when it is limited to one cloud of its project; a user login has
// User. ExpiresAt is when the credential stops working: for an admin token the token's exp,
// never the API key's (a key has no expiry; through this SDK it is the 10-minute token the SDK
// minted and renews on its own). It never carries a secret.
type WhoamiResponse struct {
	Kind      string         `json:"kind"`
	Project   *WhoamiProject `json:"project"`
	Grants    *Grants        `json:"grants"`
	Cloud     *WhoamiCloud   `json:"cloud"`
	KeyID     *string        `json:"key_id"`
	Subject   *string        `json:"subject"`
	User      *WhoamiUser    `json:"user"`
	ExpiresAt string         `json:"expires_at"`
}

// WhoamiProject is an admin token's project (the one of the API key that signed it).
type WhoamiProject struct {
	ID    string `json:"id"`
	OrgID string `json:"org_id"`
	Slug  string `json:"slug"`
	Name  string `json:"name"`
}

// WhoamiCloud is the cloud of a token limited to one cloud; Manage when it may change it.
type WhoamiCloud struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Manage bool   `json:"manage"`
}

// WhoamiUser is the user of a session or personal token.
type WhoamiUser struct {
	ID        string  `json:"id"`
	Email     string  `json:"email"`
	Name      *string `json:"name"`
	IsAdmin   bool    `json:"is_admin"`
	CreatedAt string  `json:"created_at"`
}

// LinodeConnectionAgent is the managed agent of a Linode connection and its own watchdog
// limit (Clouds.ConnectionAgent, wave 8). Usable is whether a cloud can be created on the
// connection now; MaxWatchdogHours is nil when the agent reports none or is revoked.
type LinodeConnectionAgent struct {
	ConnectionID     string   `json:"connection_id"`
	Status           string   `json:"status"`
	Usable           bool     `json:"usable"`
	AgentID          string   `json:"agent_id"`
	AgentName        *string  `json:"agent_name"`
	AgentOnline      bool     `json:"agent_online"`
	AgentRevoked     bool     `json:"agent_revoked"`
	MaxWatchdogHours *float64 `json:"max_watchdog_hours"`
	// UnusableReason says why Usable is false (wave 9): connection_revoked, agent_revoked,
	// not_enrolled, verify_failed or not_verified; nil while usable, and from older APIs.
	UnusableReason *string `json:"unusable_reason"`
}

// CloudCleanup is what a run's lab leaves in the Linode account and the steps to remove it
// by hand when no agent can tear it down (wave 9).
type CloudCleanup struct {
	RunID                string   `json:"run_id"`
	RunTag               string   `json:"run_tag"`
	SharedTags           []string `json:"shared_tags"`
	InstanceLabelPattern string   `json:"instance_label_pattern"`
	FirewallLabel        string   `json:"firewall_label"`
	VLANLabelPattern     string   `json:"vlan_label_pattern"`
	VLANLabels           []string `json:"vlan_labels"`
	RemovedByWavey       []string `json:"removed_by_wavey"`
	Steps                []string `json:"steps"`
	// SweepCommand is the agent's sweep of the run, a dry run ("wavey-agent sweep --run <run>",
	// wave 10), and SweepDeleteCommand the same with --yes; run them where the org's Linode token
	// is. Nil for a cloud Wavey staff mark down, and from older APIs.
	SweepCommand       *string `json:"sweep_command"`
	SweepDeleteCommand *string `json:"sweep_delete_command"`
	// StepsDetail is Steps with each step's kind (wave 10), same order and text; nil from older APIs.
	StepsDetail []CloudCleanupStep `json:"steps_detail"`
}

// CloudCleanupStep is one step of CloudCleanup.StepsDetail (wave 10). Kind is "linode" (by hand in
// the Linode account), "command" (Commands holds the exact commands when there are some), "api"
// (Method and Path: the mark-down) or "note".
type CloudCleanupStep struct {
	Kind     string   `json:"kind"`
	Text     string   `json:"text"`
	Commands []string `json:"commands,omitempty"`
	Method   string   `json:"method,omitempty"`
	Path     string   `json:"path,omitempty"`
}

// OwnerMarkDown says whether the caller may use the owner mark-down now, and if not why.
type OwnerMarkDown struct {
	Allowed bool    `json:"allowed"`
	Refusal *string `json:"refusal"`
	Message *string `json:"message"`
}

// CloudMarkDownInfo is who may mark a cloud down once its agent is gone, and what to remove
// first (Clouds.MarkDownInfo, wave 9). AgentGone is "agent_revoked", "no_agent" or nil;
// MarkDownBy is "owner" or "staff"; Cleanup is nil when the cloud has no run.
type CloudMarkDownInfo struct {
	CloudID            string        `json:"cloud_id"`
	CloudName          string        `json:"cloud_name"`
	Status             string        `json:"status"`
	Kind               string        `json:"kind"`
	AgentID            *string       `json:"agent_id"`
	AgentName          *string       `json:"agent_name"`
	AgentGone          *string       `json:"agent_gone"`
	LinodeConnectionID *string       `json:"linode_connection_id"`
	MarkDownBy         string        `json:"mark_down_by"`
	MarkDownPath       string        `json:"mark_down_path"`
	OwnerMarkDown      OwnerMarkDown `json:"owner_mark_down"`
	Cleanup            *CloudCleanup `json:"cleanup"`
	// NextAction is what to do while the agent is gone (wave 10): "mark_down", "move" or
	// "support", as APIError.AgentGoneNextAction; nil while the agent is active, and from older APIs.
	NextAction *string `json:"next_action"`
}

// CloudMarkedDown is what a mark-down did (wave 9).
type CloudMarkedDown struct {
	RunID                    *string  `json:"run_id"`
	Was                      string   `json:"was"`
	CancelledJobs            []string `json:"cancelled_jobs"`
	ByRole                   string   `json:"by_role"`
	RemovedByWavey           []string `json:"removed_by_wavey"`
	InstancesVerifiedByWavey bool     `json:"instances_verified_by_wavey"`
}

// CloudMarkDownResponse is the cloud after a mark-down, and what was done (nil from older APIs).
type CloudMarkDownResponse struct {
	Cloud
	MarkedDown *CloudMarkedDown `json:"marked_down"`
}

// DeployCheckStream is a stream a deploy would place on the cloud.
type DeployCheckStream struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// CapacityResponse is a cloud's provisioned capacity.
type CapacityResponse struct {
	CloudID      string           `json:"cloud_id"`
	Regions      []RegionCapacity `json:"regions"`
	EdgesNow     map[string]int   `json:"edges_now"`
	HourlyUSDMin float64          `json:"hourly_usd_min"`
	HourlyUSDMax float64          `json:"hourly_usd_max"`
	Job          *Job             `json:"job,omitempty"`
}

// AutoscalePolicy is a region's autoscaling policy.
type AutoscalePolicy struct {
	Region                    string  `json:"region"`
	Enabled                   bool    `json:"enabled"`
	ScaleUpListenersPerEdge   float64 `json:"scale_up_listeners_per_edge"`
	ScaleUpCPU                float64 `json:"scale_up_cpu"`
	ScaleDownListenersPerEdge float64 `json:"scale_down_listeners_per_edge"`
	ScaleDownCPU              float64 `json:"scale_down_cpu"`
	CooldownS                 int     `json:"cooldown_s"`
	UpdatedAt                 string  `json:"updated_at,omitempty"`
}

// AutoscaleResponse is a cloud's autoscaling policies.
type AutoscaleResponse struct {
	CloudID  string            `json:"cloud_id"`
	Policies []AutoscalePolicy `json:"policies"`
	Job      *Job              `json:"job,omitempty"`
}

// LiveResponse is a cloud's latest snapshot and listener QoE.
type LiveResponse struct {
	CloudID     string          `json:"cloud_id"`
	Snapshot    json.RawMessage `json:"snapshot"`
	AgeMS       *float64        `json:"age_ms"`
	Stale       bool            `json:"stale"`
	QoE         json.RawMessage `json:"qoe"`
	AgentOnline bool            `json:"agent_online"`
	Listeners   json.RawMessage `json:"listeners,omitempty"`
	Streams     json.RawMessage `json:"streams,omitempty"`
}

// CloudStatus is a cloud and its live state.
type CloudStatus struct {
	Cloud *Cloud
	Live  *LiveResponse
}

// MetricsQuery selects metric series. From and To are ms since the epoch; Step in seconds.
type MetricsQuery struct {
	// Series names the series; empty asks for the default (listeners) unless NoSeries is set.
	Series []string
	// NoSeries sends an empty series= (wave 6): no series, only Stalls (and StallSeries when asked).
	NoSeries bool
	Region   string
	From     int64
	To       int64
	Step     int
	// StallSeries asks for underruns and/or stall_ms (answered in StallSeries).
	StallSeries []string
}

// MetricsResponse holds metric series.
type MetricsResponse struct {
	CloudID string         `json:"cloud_id"`
	FromMS  int64          `json:"from_ms"`
	ToMS    int64          `json:"to_ms"`
	StepS   int            `json:"step_s"`
	Series  []MetricSeries `json:"series"`
	// StallSeries is set when MetricsQuery.StallSeries was given.
	StallSeries []MetricSeries `json:"stall_series,omitempty"`
	// Stalls sums the stalls of every listener on the cloud over the asked range within the
	// last 30 minutes (with MetricsQuery.Stream, that stream's); nil from APIs before wave 5.
	Stalls *StallSummary `json:"stalls,omitempty"`
	// StallsByRegion is Stalls per region with a listener in the span (by region name; with
	// MetricsQuery.Region, that region's alone); nil from APIs before wave 6.
	StallsByRegion []RegionStallSummary `json:"stalls_by_region,omitempty"`
}

// MetricSeries is one series; each point is [ts_ms, value], value nil where there is no data.
type MetricSeries struct {
	Name   string        `json:"name"`
	Region *string       `json:"region"`
	Unit   string        `json:"unit"`
	Points [][2]*float64 `json:"points"`
	// StreamID is set on one stream's series.
	StreamID string `json:"stream_id,omitempty"`
	// Scope is whose listeners it counts: hosted_region, project or stream ("" from older APIs).
	Scope string `json:"scope,omitempty"`
	// History is set when points before History.BeforeMS come from minute usage records.
	History *MetricSeriesHistory `json:"history,omitempty"`
	// StallMSUnderruns (stall_ms series only, wave 4): per point, the underruns whose
	// length stall_ms measures; fewer than the underruns series means some are unknown.
	StallMSUnderruns [][2]*float64 `json:"stall_ms_underruns,omitempty"`
	// StallMSListeners (stall_ms series only, wave 4): per point, listeners whose beacons carried stall_ms.
	StallMSListeners [][2]*float64 `json:"stall_ms_listeners,omitempty"`
}

// MetricSeriesHistory: points whose step ends at or before BeforeMS come from
// Source (usage_minutes), one value per minute; Value peak_listeners is the
// most listeners counted in each minute (the maximum over a step's minutes),
// and sum (a project's own stall series on Wavey Cloud) the minutes' sum.
type MetricSeriesHistory struct {
	BeforeMS    int64  `json:"before_ms"`
	Source      string `json:"source"`
	ResolutionS int    `json:"resolution_s"`
	Value       string `json:"value"`
}

// CloudNode is one node of a cloud.
type CloudNode struct {
	Name      string   `json:"name"`
	Role      string   `json:"role"`
	Region    string   `json:"region"`
	Site      string   `json:"site"`
	Plan      string   `json:"plan"`
	LinodeID  *int64   `json:"linode_id"`
	IPv4      *string  `json:"ipv4"`
	State     string   `json:"state"`
	Build     *string  `json:"build"`
	CPU       *float64 `json:"cpu,omitempty"`
	TxBps     *float64 `json:"tx_bps,omitempty"`
	RxBps     *float64 `json:"rx_bps,omitempty"`
	UptimeS   *float64 `json:"uptime_s,omitempty"`
	Listeners *int     `json:"listeners,omitempty"`
	UpdatedAt string   `json:"updated_at"`
}

// CloudEvent is an entry in a cloud's event log.
type CloudEvent struct {
	ID        string          `json:"id"`
	OrgID     string          `json:"org_id"`
	ProjectID string          `json:"project_id"`
	CloudID   *string         `json:"cloud_id"`
	Kind      string          `json:"kind"`
	Severity  string          `json:"severity"`
	Message   string          `json:"message"`
	Data      json.RawMessage `json:"data"`
	At        string          `json:"at"`
}

// EventsQuery filters events. Since and Until (wave 6) are ISO times or ms since the
// epoch (digits), at or after and at or before; JobID keeps the events of one job (its
// scale events, job_started, ...; wave 5).
type EventsQuery struct {
	ListOptions
	Kind, Severity, Since string
	Until                 string
	JobID                 string
}

// ProjectEvent is an event in the project-wide list, with its cloud's name (nil for an
// event of no cloud, or of a cloud that is not the project's own).
type ProjectEvent struct {
	CloudEvent
	CloudName *string `json:"cloud_name"`
}

// ProjectEventsQuery filters the project's events: EventsQuery's filters, and Cloud
// (one cloud of the project, by id or name).
type ProjectEventsQuery struct {
	EventsQuery
	Cloud string
}

// LogLine is one agent or job log line.
type LogLine struct {
	ID      int64   `json:"id"`
	CloudID string  `json:"cloud_id"`
	JobID   *string `json:"job_id"`
	Node    *string `json:"node"`
	Level   string  `json:"level"`
	Line    string  `json:"line"`
	At      string  `json:"at"`
}

// LogsQuery filters logs; After is a line id (0 = from the first page).
type LogsQuery struct {
	Job, Node, Level string
	After            int64
	Limit            int
}

// LogsResponse is a page of log lines.
type LogsResponse struct {
	Items  []LogLine `json:"items"`
	LastID *int64    `json:"last_id"`
}

// JobsQuery filters a cloud's jobs. RunID keeps one run's jobs (APIs before wave 3 ignore it here).
type JobsQuery struct {
	ListOptions
	Status, Kind, RunID string
}

// UsageQuery selects a usage range: From/To are YYYY-MM-DD (UTC); Group is day, region or region_day.
type UsageQuery struct {
	From, To, Group, CloudID string
}

// UsageRow is usage in one region, on one day, or (region_day) both; Day and Region are set for region_day.
type UsageRow struct {
	Key             string  `json:"key"`
	Day             string  `json:"day,omitempty"`
	Region          string  `json:"region,omitempty"`
	ListenerMinutes float64 `json:"listener_minutes"`
	PublishMinutes  float64 `json:"publish_minutes"`
	GBOut           float64 `json:"gb_out"`
	PeakListeners   int     `json:"peak_listeners"`
	EstimatedUSD    float64 `json:"estimated_usd"`
}

// UsageResponse is usage and estimated cost. Rates.Final is false while prices are placeholders.
type UsageResponse struct {
	ProjectID string     `json:"project_id"`
	From      string     `json:"from"`
	To        string     `json:"to"`
	Group     string     `json:"group"`
	Rows      []UsageRow `json:"rows"`
	Totals    struct {
		ListenerMinutes float64 `json:"listener_minutes"`
		PublishMinutes  float64 `json:"publish_minutes"`
		GBOut           float64 `json:"gb_out"`
		ListenerUSD     float64 `json:"listener_usd"`
		PublishUSD      float64 `json:"publish_usd"`
		GBOutUSD        float64 `json:"gb_out_usd"`
		TotalUSD        float64 `json:"total_usd"`
		Placeholder     bool    `json:"placeholder"`
	} `json:"totals"`
	Rates struct {
		ListenerMinuteUSD float64 `json:"listener_minute_usd"`
		PublishMinuteUSD  float64 `json:"publish_minute_usd"`
		GBOutUSD          float64 `json:"gb_out_usd"`
		Final             bool    `json:"final"`
		Notice            string  `json:"notice"`
	} `json:"rates"`
	InfrastructureUSD *float64 `json:"infrastructure_usd"`
}

// WebhookEndpoint is a webhook endpoint.
type WebhookEndpoint struct {
	ID        string   `json:"id"`
	ProjectID string   `json:"project_id"`
	URL       string   `json:"url"`
	KeyID     string   `json:"key_id"`
	Events    []string `json:"events"`
	Enabled   bool     `json:"enabled"`
	CreatedAt string   `json:"created_at"`
}

// WebhookCreateRequest adds an endpoint. KeyID defaults to the client's API key.
type WebhookCreateRequest struct {
	URL     string   `json:"url"`
	KeyID   string   `json:"key_id"`
	Events  []string `json:"events,omitempty"`
	Enabled *bool    `json:"enabled,omitempty"`
}

// WebhookTestResponse is the receiver's answer to a test event.
type WebhookTestResponse struct {
	DeliveryID string  `json:"delivery_id"`
	Status     *int    `json:"status"`
	Error      *string `json:"error"`
	DurationMS float64 `json:"duration_ms"`
}

// WebhookDelivery is one entry of the delivery log.
type WebhookDelivery struct {
	ID            string  `json:"id"`
	WebhookID     string  `json:"webhook_id"`
	EventID       string  `json:"event_id"`
	Event         string  `json:"event"`
	Status        string  `json:"status"`
	Attempts      int     `json:"attempts"`
	NextAttemptAt *string `json:"next_attempt_at"`
	LastStatus    *int    `json:"last_status"`
	LastError     *string `json:"last_error"`
	CreatedAt     string  `json:"created_at"`
}
