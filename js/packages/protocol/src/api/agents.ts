// Agents: `wavey-agent` runs on an operator host (Wavey's for hosted clouds,
// the customer's for BYO) and does every piece of infrastructure work. It
// holds the Linode token; the API never does.
//
// Enrolment: the dashboard makes a one-time token (1 h); the agent exchanges
// it for an agent key (`wva_...`), sent as `Authorization: Bearer` on every
// /v1/agent/* call.

import type { AllowRule, Job, JobKind, JobParamsByKind, JobProgress, JobResult, JobStreamSpec, KitRef } from '../jobs';
import type { AlertSeverity, CloudSnapshot } from '../telemetry';
import type { AutoscalePolicy, CloudCaps, CloudTopology } from '../topology';
import type { CloudKind, CloudStatus, EventKind, LogLevel } from './clouds';
import type { IsoTime } from './common';
import type { AgentLinodeVerifyTask, LinodeGrant } from './linode';

export interface Agent {
  id: string;
  org_id: string;
  name: string;
  kind: CloudKind;
  version: string | null;
  host: string | null;
  linode_account_label: string | null;
  kit: KitRef | null;
  /**
   * Kits the agent has on disk (AgentCapabilities.kits at its last enrol or
   * heartbeat), with their topology rules when it reports them. Always sent
   * by the API (absent only from older APIs).
   */
  kits?: KitRef[];
  /**
   * The agent runs a scale job over several regions at once
   * (AgentCapabilities.scale_regions at its last enrol or heartbeat); a
   * multi-region scale of its clouds is refused (409 conflict, details.reason agent_outdated) while false. Always
   * sent by the API (absent only from older APIs).
   */
  scale_regions?: boolean;
  /**
   * The longest the agent keeps a cloud's lab from now, in hours
   * (AgentCapabilities.max_watchdog_hours at its last enrol or heartbeat):
   * an extension beyond it is refused with reason 'beyond_agent_limit'
   * ("this agent keeps a cloud at most 4 h"). It also limits a deploy's
   * watchdog_hours (no clock slack there; beyondAgentDeployLimit), which the
   * API refuses since wave 6 (AgentWatchdogLimitDetails). On the agent list
   * (GET /v1/agents) as on one agent. Null when the agent does not
   * report it (older agents). Always sent by the API since wave 4 (absent
   * only from older APIs).
   */
  max_watchdog_hours?: number | null;
  /** Clouds this agent runs. */
  cloud_ids: string[];
  /** Their names, in the order of cloud_ids. Always sent by the API (absent only from older APIs). */
  cloud_names?: string[];
  /**
   * The clouds that stop the agent from being revoked (DELETE answers 409
   * cloud_busy while there is one): those not draft or down, or with a run
   * id (a cancelled deploy's lab may exist). Empty when it may be revoked.
   * Always sent by the API (absent only from older APIs).
   */
  busy_clouds?: AgentBusyCloud[];
  /**
   * Whether the calling user may revoke this agent with `force=true`
   * (wave 10), the revoke's own rule: Wavey staff always (if not a mere
   * member of its org); the org's owners and admins for their own `byo`
   * agent when none of its busy_clouds is on a Wavey-managed Linode
   * connection (AgentBusyCloud.linode_connection_id); never an org member
   * (who may not revoke at all). Absent from older APIs.
   */
  may_force_revoke?: boolean;
  online: boolean;
  last_seen_at: IsoTime | null;
  created_at: IsoTime;
  revoked_at: IsoTime | null;
}

/** Agent.busy_clouds: a cloud that must be torn down before its agent is revoked. */
export interface AgentBusyCloud {
  id: string;
  name: string;
  project_id: string;
  status: CloudStatus;
  run_id: string | null;
  /**
   * The Linode connection the cloud is on (wave 10), null on the org's own
   * agent's account: such a cloud keeps a force revoke for Wavey staff
   * (Agent.may_force_revoke). Absent from older APIs.
   */
  linode_connection_id?: string | null;
}

// POST /v1/agents/enrolments  (session or admin token)
export interface AgentEnrolmentCreateRequest {
  /** Default the caller's only org. */
  org_id?: string;
  name?: string;
  /** Default 'byo'. 'hosted' only for Wavey staff. */
  kind?: CloudKind;
}

export interface AgentEnrolmentCreateResponse {
  /** `wve_...`; one use, valid 1 h; shown once. */
  enrolment_token: string;
  expires_at: IsoTime;
  /** The command to run on the operator host, e.g. "npx wavey-agent enrol --token wve_...". */
  command: string;
}

// GET /v1/agents -> List<Agent>         (session)
// GET /v1/agents/{agent} -> Agent       (session; agents of the caller's orgs)
// DELETE /v1/agents/{agent}?force= -> Deleted  (session; revokes the agent key)
// Refused with 409 cloud_busy, naming them, while the agent runs a cloud that
// is not draft or down or that has a run id (revoking would orphan it); tear
// those down first. `force=true` revokes anyway: Wavey staff, and the org's
// owners and admins for their own byo agent when none of those clouds is on a
// Wavey-managed Linode connection (Agent.may_force_revoke says so per user).
export interface AgentRevokeQuery {
  force?: boolean;
}

/**
 * DELETE /v1/agents/{agent}: Deleted, plus (wave 9) the jobs that were still
 * queued for the agent's clouds and were cancelled (a revoked agent never
 * polls again): each cloud goes back to the status it had before the job, as
 * a user's cancel. Claimed and running jobs are left for a mark-down.
 * Absent from older APIs.
 */
export interface AgentRevokeResponse {
  id: string;
  deleted: true;
  /** The cancelled jobs' ids (wave 9). */
  cancelled_jobs?: string[];
  /**
   * The same jobs, in the same order, with their kind and cloud (wave 10),
   * so a client can say "the scale of cloud main was cancelled" without
   * reading each job. Absent from older APIs.
   */
  cancelled_jobs_detail?: AgentRevokeCancelledJob[];
}

/** AgentRevokeResponse.cancelled_jobs_detail: a queued job the revoke cancelled (wave 10). */
export interface AgentRevokeCancelledJob {
  id: string;
  kind: JobKind;
  cloud_id: string;
  cloud_name: string;
  /** The cloud's project (an agent may run clouds of several projects of its org). */
  project_id: string;
}

/** What the agent can do, reported at enrolment and on every heartbeat. */
export interface AgentCapabilities {
  /** Verbs the kit's tools offer (from --help), e.g. ["up","grow","replace","down","roll","scale"]. */
  kit_verbs: string[];
  /** Kits the agent has on disk and can deploy. */
  kits: KitRef[];
  /** Local guards (the agent enforces the lower of these and the cloud's caps). */
  max_nodes: number;
  max_hourly_usd: number;
  /** Total Linode spend the agent allows itself, USD. */
  spend_cap_usd: number;
  /** Whether a Linode token is configured on the host (the token itself is never sent). */
  linode_token_present: boolean;
  /**
   * A managed agent's X25519 public key (raw 32 bytes, base64url): customers
   * seal Linode tokens to it (api/linode.ts). The private key stays in the
   * agent's config dir (mode 600). Absent on agents that take no sealed tokens.
   */
  seal_public_key?: string;
  /**
   * The agent runs scale jobs over several regions (ScaleParams.regions).
   * Without it the API queues only single-region scale jobs for its clouds.
   */
  scale_regions?: boolean;
  /**
   * The most hours from now the agent keeps a lab's watchdog (its own limit,
   * at most MAX_WATCHDOG_HOURS); it refuses a longer extension with reason
   * 'beyond_agent_limit'. Optional (wave 4): shown as
   * Agent.max_watchdog_hours, null when left out. A number > 0.
   */
  max_watchdog_hours?: number;
}

// POST /v1/agent/enrol  (public; the enrolment token authenticates)
export interface AgentEnrolRequest {
  enrolment_token: string;
  name: string;
  host: string;
  version: string;
  /** Free label for the Linode account, e.g. "acme-prod" (no token, no account id needed). */
  linode_account_label?: string;
  capabilities: AgentCapabilities;
}

export interface AgentEnrolResponse {
  agent_id: string;
  /** `wva_...`; store it locally (mode 600); shown once. */
  agent_key: string;
  org_id: string;
  api_base: string;
  heartbeat_interval_s: number;
  telemetry_interval_s: number;
}

// POST /v1/agent/heartbeat  (agent)
export interface AgentHeartbeatRequest {
  version: string;
  uptime_s: number;
  capabilities: AgentCapabilities;
  clouds: {
    cloud_id: string;
    run_id: string | null;
    status: CloudStatus;
    hourly_usd: number;
    /**
     * The Linode cost of `run_id` so far from the agent's ledger, USD (billed
     * hours times list price). Shown as Cloud.cost_so_far_usd; without it the
     * API estimates. Optional.
     */
    cost_usd?: number;
    /**
     * When the ledger computed cost_usd (ISO 8601; it refreshes every few
     * minutes). Shown as Cloud.cost_so_far_as_of; without it the heartbeat's
     * time is used. A time after the heartbeat counts as the heartbeat's.
     */
    cost_as_of?: IsoTime;
    /**
     * The lab watchdog's actual deadline for `run_id` (ISO 8601), as the
     * agent holds it now: after applying or refusing an extension, and after
     * a resume or scale moved it. Shown as Cloud.watchdog_deadline (source
     * 'agent') once the agent has answered the latest extension. Optional.
     */
    watchdog_deadline?: IsoTime | null;
  }[];
  /** Linode spend the agent has recorded since enrolment, USD. */
  spend_usd: number;
}

export interface AgentHeartbeatResponse {
  ok: true;
  server_time_ms: number;
  /** Jobs the agent holds that the API wants stopped (user cancelled). */
  cancel_job_ids: string[];
  /**
   * The current stream spec (names, mesh ids, codecs) of each cloud the agent
   * reported. The agent replaces the spec it captured with the last job, so a
   * stream renamed, moved to another mesh id or added to a running cloud is
   * reported under its current name and id. Absent from older APIs.
   */
  streams?: { cloud_id: string; streams: JobStreamSpec[] }[];
  /**
   * For each reported cloud on a Linode connection: its sealed token (or null
   * once the connection is revoked: the agent forgets it). Managed agents only.
   */
  linode?: { cloud_id: string; grant: LinodeGrant | null }[];
  /**
   * Lab watchdog deadlines a user set (POST .../clouds/{c}/watchdog) for the
   * run each reported cloud runs now. Sent on every heartbeat while it holds;
   * the agent moves its watchdog for that run to `deadline` (it may be later
   * than the deploy's watchdog_hours allowed, never more than
   * MAX_WATCHDOG_HOURS from when it was set). Absent when there is none.
   */
  watchdog_extensions?: WatchdogExtension[];
}

export interface WatchdogExtension {
  cloud_id: string;
  run_id: string;
  /** ISO 8601: tear the run down at this time unless extended again. */
  deadline: IsoTime;
}

/** Everything the agent needs about a cloud to run a job, sent with each job. */
export interface AgentCloudContext {
  id: string;
  project_id: string;
  name: string;
  kind: CloudKind;
  status: CloudStatus;
  run_id: string | null;
  kit: KitRef | null;
  topology: CloudTopology;
  caps: CloudCaps;
  streams: JobStreamSpec[];
  allow: AllowRule[];
  policies: AutoscalePolicy[];
  /** The org of the cloud's project. */
  org_id?: string;
  /**
   * The Linode connection whose sealed token this cloud runs on (managed
   * agents); null or absent: the agent's own Linode token.
   */
  linode_connection_id?: string | null;
  /**
   * The run's lab watchdog deadline as the API has it (Cloud.watchdog_deadline:
   * the agent's own report once it answered the latest extension, else the
   * pending extension, else the deploy's); null with no run.
   */
  watchdog_deadline?: IsoTime | null;
}

// GET /v1/agent/jobs/next?wait=25  (agent; long poll, at most LIMITS.jobPollMaxWaitS)
export interface AgentJobNextQuery {
  wait?: number;
}

export interface AgentJobNextResponse {
  /** null when nothing arrived within `wait`; poll again. The job is now `claimed`. */
  job: Job | null;
  cloud: AgentCloudContext | null;
  /** The sealed token of the job's cloud when it runs on a Linode connection (null: revoked). */
  linode?: LinodeGrant | null;
  /** Newly connected Linode tokens to check (read-only calls), claimed by this poll. */
  verify?: AgentLinodeVerifyTask[];
}

// POST /v1/agent/jobs  (agent): record work the agent started itself, e.g. an
// autoscaler action or a watchdog teardown. The job is created `running` and
// owned by the calling agent.
export interface AgentJobCreateRequest<K extends JobKind = JobKind> {
  cloud_id: string;
  kind: K;
  params: JobParamsByKind[K];
  /** e.g. "autoscaler", "watchdog". */
  created_by: string;
}

export interface AgentJobCreateResponse {
  job: Job;
}

// POST /v1/agent/jobs/{job}/progress  (agent). The first progress moves claimed -> running.
export type AgentJobProgressRequest = JobProgress;

export interface AgentJobProgressResponse {
  ok: true;
  /** True when the user cancelled; the agent should stop safely and finish as cancelled. */
  cancel: boolean;
}

// POST /v1/agent/jobs/{job}/finish  (agent)
export interface AgentJobFinishRequest {
  status: 'succeeded' | 'failed' | 'cancelled';
  /**
   * Also allowed with 'failed' and 'cancelled': what the job did before it
   * stopped (e.g. a scale job's regions already changed; see ScaleResult.regions).
   */
  result?: JobResult;
  error?: string;
  /**
   * Updated cloud fields the job changed. Applied with any status:
   * `hourly_usd` after a failed or cancelled job that changed nodes (a
   * partial ScaleResult) is the price of what runs now. A cancelled job
   * without `status` here returns the cloud to its status before the job;
   * `hourly_usd` is applied all the same.
   */
  cloud?: {
    status?: CloudStatus;
    run_id?: string | null;
    kit?: KitRef | null;
    hourly_usd?: number;
  };
}

export interface AgentJobFinishResponse {
  ok: true;
}

// POST /v1/agent/telemetry  (agent): one snapshot per cloud it runs
export interface AgentTelemetryRequest {
  snapshots: CloudSnapshot[];
}

export interface AgentTelemetryResponse {
  ok: true;
  accepted: number;
  /** Per-snapshot problems (unknown cloud, invalid shape). */
  rejected: { cloud_id: string; problems: string[] }[];
}

// POST /v1/agent/events  (agent; at most LIMITS.maxEventsPerPost)
export interface AgentEventInput {
  cloud_id: string;
  kind: EventKind;
  severity: AlertSeverity;
  message: string;
  data?: Record<string, unknown>;
  at_ms?: number;
}

export interface AgentEventsRequest {
  events: AgentEventInput[];
}

export interface AgentEventsResponse {
  ok: true;
  accepted: number;
}

// POST /v1/agent/logs  (agent; at most LIMITS.maxLogLinesPerPost; secrets must be scrubbed first)
export interface AgentLogInput {
  cloud_id: string;
  job_id?: string;
  node?: string;
  level: LogLevel;
  line: string;
  at_ms: number;
}

export interface AgentLogsRequest {
  lines: AgentLogInput[];
}

export interface AgentLogsResponse {
  ok: true;
  accepted: number;
  /** Lines dropped by the per-cloud cap. */
  dropped: number;
}
