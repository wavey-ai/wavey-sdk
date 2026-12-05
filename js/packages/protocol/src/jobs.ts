// Jobs: work the API queues for a cloud's agent. The agent claims a job by
// long-polling `GET /v1/agent/jobs/next`, posts progress, and finishes it.
//
// Lifecycle:  queued -> claimed -> running -> succeeded | failed | cancelled
//             queued -> cancelled            (cancelled before any agent took it)
//             claimed -> queued              (claim lease expired; the API requeues)
// One job at a time per cloud: the API does not hand out a cloud's next job
// while one is claimed or running.

import type { AutoscalePolicy, CloudCaps, CloudTopology, KitTopologyRules, RegionCapacity } from './topology';
import type { NodeRole, NodeState } from './telemetry';
import type { Codec } from './api/streams';
import type { LoadtestParams, LoadtestProgress, LoadtestResult } from './loadtest';

export const JOB_KINDS = ['deploy', 'scale', 'upgrade', 'teardown', 'allow', 'policy', 'loadtest'] as const;
export type JobKind = (typeof JOB_KINDS)[number];

export const JOB_STATUSES = ['queued', 'claimed', 'running', 'succeeded', 'failed', 'cancelled'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const JOB_TERMINAL: ReadonlySet<JobStatus> = new Set(['succeeded', 'failed', 'cancelled']);

const TRANSITIONS: Readonly<Record<JobStatus, readonly JobStatus[]>> = {
  queued: ['claimed', 'cancelled'],
  claimed: ['running', 'queued', 'failed', 'cancelled'],
  running: ['succeeded', 'failed', 'cancelled'],
  succeeded: [],
  failed: [],
  cancelled: [],
};

export function canTransition(from: JobStatus, to: JobStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function isJobKind(value: unknown): value is JobKind {
  return typeof value === 'string' && (JOB_KINDS as readonly string[]).includes(value);
}

/** Seconds an agent may hold a claimed job without progress before the API requeues it. */
export const JOB_CLAIM_LEASE_S = 120;

// ---- params per kind ----

/** A pinned mesh kit: the needletail tools plus av-mesh, av-contrib, daw-nexus heads. */
export interface KitRef {
  /** Kit id, e.g. "wave9-e641b51". */
  id: string;
  needletail?: string;
  av_mesh?: string;
  av_contrib?: string;
  daw_nexus?: string;
  /**
   * What the kit's own tools refuse in a topology, beyond Wavey's rules
   * (topologyProblems). Reported by the agent with each kit in its
   * capabilities; when present the API refuses, with a 400, a topology the
   * kit would refuse at deploy (cloud create, capacity change, deploy).
   */
  topology_rules?: KitTopologyRules;
}

export interface DeployParams {
  kit: KitRef;
  /** Linode run id for tags and labels (`needletail-small-mesh-<run id>`). */
  run_id: string;
  topology: CloudTopology;
  caps: CloudCaps;
  /** Streams the contributor is configured with. */
  streams: JobStreamSpec[];
  /** Lab watchdog: tear down after this many hours unless renewed. Null or 0 for indefinite hosted production clouds. */
  watchdog_hours: number | null;
  /**
   * Serve WebTransport on the edges too (the wave 9 kit renders it only on
   * forwarders; edges get HTTP/3). Absent means true.
   */
  edge_webtransport?: boolean;
}

export interface JobStreamSpec {
  stream_id: string;
  name: string;
  mesh_stream_id: string;
  codec: Codec;
  channels: 1 | 2;
  frame_us: number;
  bitrate: number;
}

/**
 * A scale job. One region: `region` and `edges`, no `regions` (the shape
 * every agent knows). Several regions in one job: `regions` lists them all
 * (two or more, each region once) and `region`/`edges` repeat its first
 * entry; the API queues these only for an agent that reports
 * capabilities.scale_regions, which then scales every listed region (scale
 * downs drain first) and finishes with ScaleResult.regions.
 */
export interface RegionPowerSpec {
  region: string;
  /** True to wake/add the region (provision dedicated Linodes); false to sleep (delete its Linodes to save cost). */
  enabled: boolean;
}

export interface ScaleParams {
  region: string;
  /** Target edge count. Scale-down drains edges first. */
  edges: number;
  /** Several regions in one job (see above); absent for one region. */
  regions?: ScaleTarget[];
  /** Whole-region power action (sleep all region nodes to $0/h or wake/add them). */
  region_power?: RegionPowerSpec;
  reason: 'manual' | 'autoscale' | 'capacity';
  /** Longest wait for listeners to leave a draining edge. */
  drain_timeout_s: number;
}

export interface ScaleTarget {
  region: string;
  /** Target edge count in the region. */
  edges: number;
}

export const UPGRADE_TIERS = ['edges', 'forwarders', 'contributor', 'all'] as const;
export type UpgradeTier = (typeof UPGRADE_TIERS)[number];

export interface UpgradeParams {
  kit: KitRef;
  /** `all` rolls edges, then forwarders, then the contributor. */
  tier: UpgradeTier;
}

export interface TeardownParams {
  run_id: string;
  reason: 'user' | 'watchdog' | 'failed_deploy' | 'spend_cap';
  /** Collect raw data to ~/needletail-data/<run id>/ before deleting. Always true today. */
  archive: true;
}

export interface PortSpec {
  proto: 'udp' | 'tcp';
  /** Single port, or the start of a range with `to`. */
  port: number;
  to?: number;
}

export interface AllowRule {
  /** IPv4/IPv6 CIDRs; "0.0.0.0/0" and "::/0" for everyone (listener ports only). */
  cidrs: string[];
  ports: PortSpec[];
  purpose: 'listeners' | 'publisher';
  /** ISO 8601; the agent removes the rule after this. */
  expires_at?: string;
}

export interface AllowParams {
  /** The full desired set of extra rules (not a delta). */
  rules: AllowRule[];
}

export interface PolicyParams {
  capacity: RegionCapacity[];
  policies: AutoscalePolicy[];
  /**
   * What queued it (absent from jobs queued by older APIs):
   * - 'capacity': PUT .../capacity changed a region's capacity;
   * - 'autoscale': PUT .../autoscale changed the policies;
   * - 'caps': PATCH .../clouds/{c} changed the cloud's caps (the agent reads
   *   them from the job's context, AgentCloudContext.caps).
   */
  reason?: PolicyReason;
  /**
   * With reason 'caps' (wave 4): the cloud's caps after the change (the same
   * as the job's AgentCloudContext.caps when queued), so the agent's log can
   * say what changed. Absent with another reason and from older APIs.
   */
  caps?: CloudCaps;
  /** With reason 'caps' (wave 4): the caps before the change. Absent otherwise. */
  caps_before?: CloudCaps;
}

export const POLICY_REASONS = ['capacity', 'autoscale', 'caps'] as const;
export type PolicyReason = (typeof POLICY_REASONS)[number];

export interface JobParamsByKind {
  deploy: DeployParams;
  scale: ScaleParams;
  upgrade: UpgradeParams;
  teardown: TeardownParams;
  allow: AllowParams;
  policy: PolicyParams;
  loadtest: LoadtestParams;
}

export type JobParams = JobParamsByKind[JobKind];

// ---- progress and results ----

export interface JobProgressNode {
  name: string;
  role?: NodeRole;
  region?: string;
  state: NodeState | 'creating' | 'created' | 'deleting' | 'deleted';
  ipv4?: string;
}

export interface JobProgress {
  /** A step name from JOB_STEPS for the kind (others allowed, shown as given). */
  step: string;
  message: string;
  /** 0..100. */
  pct?: number;
  nodes?: JobProgressNode[];
  /** A load test's live progress (kind loadtest). */
  loadtest?: LoadtestProgress;
  /**
   * The job's step timeline, built by the API from the agent's progress posts
   * (anything the agent sends here is replaced): a new step name starts a step
   * and finishes the one before; the job's finish closes the last. The newest
   * JOB_STEPS_MAX are kept. Absent from older APIs and before any progress.
   */
  steps?: JobStepTiming[];
}

export interface JobStepTiming {
  step: string;
  /** The step's latest progress message (at most JOB_STEP_MESSAGE_MAX characters). */
  message?: string;
  started_at: string;
  /** Null while the step runs. */
  finished_at: string | null;
}

/** Steps kept in JobProgress.steps (the oldest are dropped beyond this). */
export const JOB_STEPS_MAX = 50;
export const JOB_STEP_MESSAGE_MAX = 200;

/**
 * The next step timeline after a progress post at `at` (ISO): the same step
 * name updates the open step's message, another one closes it and starts a
 * new one.
 */
export function nextJobSteps(prev: readonly JobStepTiming[] | undefined, step: string, message: string, at: string): JobStepTiming[] {
  const steps = (prev ?? []).map((s) => ({ ...s }));
  const last = steps[steps.length - 1];
  const msg = message ? { message: message.slice(0, JOB_STEP_MESSAGE_MAX) } : {};
  if (last && last.step === step && last.finished_at === null) {
    if (message) last.message = msg.message;
  } else {
    if (last && last.finished_at === null) last.finished_at = at;
    steps.push({ step, ...msg, started_at: at, finished_at: null });
  }
  return steps.slice(-JOB_STEPS_MAX);
}

/** The timeline with its open step closed at `at` (a job's finish). */
export function closeJobSteps(prev: readonly JobStepTiming[] | undefined, at: string): JobStepTiming[] {
  return (prev ?? []).map((s) => (s.finished_at === null ? { ...s, finished_at: at } : { ...s }));
}

export const JOB_STEPS: Readonly<Record<JobKind, readonly string[]>> = {
  deploy: ['validate', 'create', 'provision', 'warm', 'tls', 'push', 'start', 'firewall', 'ready', 'done'],
  scale: ['validate', 'create', 'provision', 'warm', 'start', 'drain', 'remove', 'ready', 'done'],
  upgrade: ['validate', 'stage', 'roll_edges', 'roll_forwarders', 'roll_contributor', 'verify', 'done'],
  teardown: ['drain', 'archive', 'delete', 'sweep', 'done'],
  allow: ['apply', 'done'],
  policy: ['apply', 'done'],
  loadtest: ['validate', 'create', 'provision', 'warm', 'install', 'run', 'collect', 'delete', 'done'],
};

/**
 * The `warm` step: the free memory of each new node is written once over SSH
 * before its services start (fresh Linode guests otherwise stall 0.1-4 s the
 * first time they touch memory: soft lockups clearing 2 MB huge pages). A
 * quality measure: a node whose warm failed after a retry still serves.
 */
export interface WarmMemoryResult {
  /** Nodes this job warmed. */
  warmed: string[];
  /** Nodes whose warm failed twice; they may stall on first memory use. */
  not_warmed: string[];
  /** Nodes warmed by an earlier attempt (a resumed deploy), not warmed again. */
  already_warmed?: string[];
  /** The agent's config has warm_memory false: nothing was warmed. */
  skipped?: boolean;
}

export interface DeployResult {
  run_id: string;
  nodes: number;
  hourly_usd: number;
  /** Where the agent archived raw data (on the agent host). */
  archive_dir?: string;
  /** The deploy resumed a lab that already existed (no instance was created). */
  resumed?: boolean;
  /** Set on a failed deploy whose lab was kept for a retry (a failed job carries this result too). */
  kept_lab?: KeptLab;
  /** Memory warming of the lab's nodes before push. */
  warm?: WarmMemoryResult;
}

/**
 * A lab kept after a failed deploy. Linode bills every instance by the whole
 * hour from its creation, so a failed step is retried on the lab already
 * paid for: the agent keeps it until shortly before that hour ends, and a
 * new deploy of the cloud resumes it (no new instances) in the meantime.
 */
export interface KeptLab {
  run_id: string;
  /** The deploy step that still failed after its retries. */
  failed_step: string;
  error: string;
  /** ISO 8601: end of the whole hours already billed (the earliest node's). */
  paid_until: string;
  /** ISO 8601: when the agent tears the lab down unless a deploy resumes it. */
  teardown_at: string;
}

/** How long before a kept lab's paid hour ends the agent tears it down. */
export const KEPT_LAB_TEARDOWN_MARGIN_S = 300;

export interface ScaleResult {
  region: string;
  from_edges: number;
  to_edges: number;
  /** Memory warming of the edges created (scale up through the agent's own add). */
  warm?: WarmMemoryResult;
  /**
   * A several-region job (ScaleParams.regions): one entry per region scaled;
   * region/from_edges/to_edges then repeat the first. The API emits one
   * scale_up / scale_down event per entry that changed.
   *
   * A failed or cancelled scale job may finish with a result too: list only
   * the regions it changed before it stopped (to_edges as they are now). The
   * API emits their events, with data.partial true and data.job_status.
   *
   * Such a partial result can come from a single-region job too (e.g. a
   * scale up from 2 to 4 that created one edge, then failed: region,
   * from_edges 2, to_edges 3, and no `regions`). With it the agent sends the
   * price of what now runs as AgentJobFinishRequest.cloud.hourly_usd; the
   * API applies it whether the job failed or was cancelled.
   */
  regions?: ScaleRegionResult[];
  /**
   * The cloud's price per hour after the job (wave 5), USD, optional: the
   * API applies it as AgentJobFinishRequest.cloud.hourly_usd (Cloud.hourly_usd
   * and the scale events' data.hourly_usd), with any status, when the finish
   * carries no cloud.hourly_usd (that one wins when both are sent). A number
   * >= 0; anything else is ignored. Older APIs ignore it: an agent that
   * must work with them keeps sending cloud.hourly_usd.
   */
  hourly_usd?: number;
}

export interface ScaleRegionResult {
  region: string;
  from_edges: number;
  to_edges: number;
  warm?: WarmMemoryResult;
}

export interface UpgradeResult {
  kit: string;
  tier: UpgradeTier;
  nodes_rolled: number;
}

export interface TeardownResult {
  run_id: string;
  deleted: number;
  /** Anything with the run tag still present after the sweep (should be empty). */
  left: string[];
  /** Linode cost of the run, billed hours times list price. */
  cost_usd?: number;
  archive_dir?: string;
}

export interface JobResultByKind {
  deploy: DeployResult;
  scale: ScaleResult;
  upgrade: UpgradeResult;
  teardown: TeardownResult;
  allow: { rules: number };
  policy: { regions: number };
  loadtest: LoadtestResult;
}

export type JobResult = JobResultByKind[JobKind];

/** A job as stored and listed by the API. */
export interface Job<K extends JobKind = JobKind> {
  id: string;
  cloud_id: string;
  kind: K;
  params: JobParamsByKind[K];
  status: JobStatus;
  progress: JobProgress | null;
  result: JobResultByKind[K] | null;
  /** User id, `autoscaler`, or `system`. */
  created_by: string;
  created_at: string;
  claimed_at: string | null;
  finished_at: string | null;
  error: string | null;
  /**
   * The cloud's run when the job was queued (a deploy or teardown: the run
   * its params name). Null for a job queued with no run, or before the API
   * recorded it (26 Nov 2026). Absent from older APIs.
   */
  run_id?: string | null;
}
