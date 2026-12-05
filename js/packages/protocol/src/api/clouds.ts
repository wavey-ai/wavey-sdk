// Clouds: a Needletail mesh deployed on Linode for a project, either
// Wavey-hosted or in the customer's own Linode account (BYO, through their
// agent). Also capacity, autoscaling, live state, metrics, nodes, events,
// logs and jobs.

import type { Job, JobKind, JobStatus, KitRef, ScaleTarget, UpgradeTier, WarmMemoryResult } from '../jobs';
import type { AlertSeverity, CloudSnapshot, Lane, MetricSeries, MetricSeriesName, NodeRole, NodeState, StallMetricSeriesName, StallSeries, StallSummary, RegionStallSummary } from '../telemetry';
import type { AutoscalePolicy, CloudCaps, CloudTopology, RegionCapacity } from '../topology';
import type { WebhookEventName } from '../webhook';
import type { IsoTime } from './common';

export const CLOUD_STATUSES = ['draft', 'deploying', 'running', 'scaling', 'upgrading', 'tearing_down', 'down', 'failed'] as const;
export type CloudStatus = (typeof CLOUD_STATUSES)[number];

export type CloudKind = 'hosted' | 'byo';

/** Cloud.watchdog_deadline_source. */
export type WatchdogDeadlineSource = 'agent' | 'requested' | 'deploy';

/**
 * Two watchdog deadlines (ISO) are the same when they fall in the same whole
 * second: the kit keeps a lab's deadline in seconds, while an extension may
 * carry milliseconds (a current agent echoes them when it holds that second;
 * older agents report `.000Z`). False when either is missing or unparseable.
 */
export function sameWatchdogSecond(a: IsoTime | null | undefined, b: IsoTime | null | undefined): boolean {
  const x = a ? Date.parse(a) : Number.NaN;
  const y = b ? Date.parse(b) : Number.NaN;
  return Number.isFinite(x) && Number.isFinite(y) && Math.floor(x / 1000) === Math.floor(y / 1000);
}

export interface Cloud {
  id: string;
  project_id: string;
  name: string;
  kind: CloudKind;
  provider: 'linode';
  status: CloudStatus;
  /** Agent that runs this cloud's jobs (BYO: the customer's; hosted: Wavey's). */
  agent_id: string | null;
  /**
   * That agent's name (wave 7), as the deploy's beyond_agent_limit 400
   * names it (AgentWatchdogLimitDetails.agent_name), so a client's own check
   * before sending can say the same. Null with no agent. A revoked agent is
   * still named, as agent_id still points at it (it runs no more jobs, and
   * the API checks no limit for it). Always sent since wave 7; absent from
   * older APIs.
   */
  agent_name?: string | null;
  /**
   * Whether the agent agent_id points at is revoked (wave 8; DELETE
   * /v1/agents/{id}). Such an agent runs no more jobs (a deploy, scale or
   * upgrade answers 409 "the cloud has no agent", since wave 9 with
   * details.reason 'agent_revoked', AgentGoneDetails) and the API checks no
   * limit for it, so while this is true agent_max_watchdog_hours is null: a
   * client's own check before a deploy or an extension skips it, and should
   * not build the beyond_agent_limit message for it. False with no agent.
   * Always sent since wave 8; absent from older APIs, which send a revoked
   * agent's limit in agent_max_watchdog_hours (an older client can only tell
   * from GET /v1/agents/{id}'s revoked_at, with a user login).
   */
  agent_revoked?: boolean;
  /** When that agent was revoked (wave 8); null when it is not, or with no agent. Absent from older APIs. */
  agent_revoked_at?: IsoTime | null;
  /** Linode run id while deployed (tags/labels), else null. */
  run_id: string | null;
  kit: KitRef | null;
  topology: CloudTopology;
  caps: CloudCaps;
  /** Linode list price per hour of what is deployed now (0 when down). */
  hourly_usd: number;
  /** Floor and ceiling price per hour of the topology. */
  hourly_usd_min: number;
  hourly_usd_max: number;
  /** The job in progress, if any. */
  active_job_id: string | null;
  /**
   * A byo cloud run by a Wavey-managed agent with a sealed Linode token
   * (api/linode.ts); null when the cloud's own agent holds the token.
   */
  linode_connection_id?: string | null;
  /**
   * When the agent's lab watchdog tears the run down unless extended (POST
   * .../watchdog). Null when the cloud has no run (draft, down). Absent from
   * older APIs. Its origin is `watchdog_deadline_source`:
   * - 'agent': the lab's actual deadline, as the agent's heartbeat reports it
   *   for this run (preferred once the agent has answered the latest extension;
   *   a report that is the requested deadline to the whole second answers it
   *   at once, and the requested value is then shown, see sameWatchdogSecond);
   * - 'requested': a user's extension the agent has not answered yet;
   * - 'deploy': the start of the run's first deploy plus that deploy's
   *   watchdog_hours (a later deploy that resumes the lab does not move it,
   *   as the kit keeps the original deadline); no report yet.
   */
  watchdog_deadline?: IsoTime | null;
  /** Where watchdog_deadline comes from; null with no run. Absent from older APIs. */
  watchdog_deadline_source?: WatchdogDeadlineSource | null;
  /**
   * The user's latest extension for the current run (POST .../watchdog),
   * whether or not the agent applied it: when it differs from
   * watchdog_deadline with source 'agent' (compare to the whole second:
   * sameWatchdogSecond), the agent kept another deadline (see the
   * `watchdog_extension_refused` event). Null when there is none.
   */
  watchdog_requested_deadline?: IsoTime | null;
  /**
   * The lab's deadline as the agent last reported it for the current run
   * (heartbeat clouds[].watchdog_deadline), whatever the source: while the
   * source is 'requested' it is the shut-off that still applies until the
   * agent answers the extension. Null when the agent has not reported one
   * for this run (or with no run). Absent from older APIs.
   */
  watchdog_agent_deadline?: IsoTime | null;
  /**
   * Why the agent kept its deadline instead of the current extension: the
   * `reason` of its latest `watchdog_extension_refused` event for the current
   * run and watchdog_requested_deadline (to the whole second). Null when it
   * refused none, when the lab now holds the requested deadline (applied
   * later), when a newer extension replaced the refused one, or when the
   * event gave no reason. A refusal also counts as the agent's answer: the
   * source is then 'agent'. Lets a token that may not read events show why.
   * Absent from older APIs. Null alone does not tell "no refusal" from
   * "refused without a reason": read `watchdog_refused` for that.
   */
  watchdog_refusal_reason?: WatchdogRefusalReason | (string & {}) | null;
  /**
   * True while the agent's refusal of the current extension stands (the
   * case in which watchdog_refusal_reason is set), whether or not the event
   * gave a reason: `watchdog_refused && watchdog_refusal_reason === null`
   * is "refused without a reason". False when there is no such refusal (none
   * posted, applied later, or replaced by a newer extension) and with no
   * run. Always sent since wave 4; absent from older APIs.
   */
  watchdog_refused?: boolean;
  /**
   * With a standing refusal whose reason is 'beyond_agent_limit' (wave 5):
   * the agent's limit in hours, so "this agent keeps a cloud at most 4 h"
   * can be said from the cloud alone (an API key or a token limited to the
   * cloud reads neither agents nor, perhaps, events). The refusal event's
   * data.max_watchdog_hours (the agent's own figure, else the capability
   * the API added when the event came), else the agent's reported
   * capability now. Null with any other reason, no refusal, or no figure.
   * Absent from older APIs.
   */
  watchdog_refusal_max_hours?: number | null;
  /**
   * The cloud's agent's own limit, in hours (wave 5): its last reported
   * AgentCapabilities.max_watchdog_hours, as Agent.max_watchdog_hours. The
   * agent refuses an extension more than this many hours from now, plus
   * AGENT_WATCHDOG_SKEW_S of clock slack ('beyond_agent_limit'), so a
   * client can warn before asking: beyondAgentWatchdogLimit(hours,
   * agent_max_watchdog_hours). Null with no agent or when the agent
   * does not report it. Always sent since wave 5; absent from older APIs.
   * Since wave 8 also null while the agent is revoked (agent_revoked): the
   * API applies no limit of a revoked agent, so a client that passes null
   * to beyondAgentWatchdogLimit or beyondAgentDeployLimit rightly skips it.
   * An API before wave 8 sends the revoked agent's last figure here.
   * watchdog_refusal_max_hours still gives a standing refusal's figure.
   */
  agent_max_watchdog_hours?: number | null;
  /**
   * The latest deadline an extension may set: the start of the run's first
   * deploy plus MAX_WATCHDOG_HOURS (the kit's limit on a lab's life). Null
   * with no run. Absent from older APIs.
   */
  watchdog_deadline_max?: IsoTime | null;
  /**
   * Linode cost of the current run so far, USD; null with no run. From the
   * agent's ledger when its heartbeat reports one for this run
   * (`cost_so_far_source: 'agent'`); otherwise an ESTIMATE: the hourly price
   * now (hourly_usd, or the topology's floor while it is 0) times the hours
   * begun since the run's first deploy started (Linode bills each started
   * hour), `cost_so_far_source: 'estimate'`. Absent from older APIs.
   */
  cost_so_far_usd?: number | null;
  cost_so_far_source?: 'agent' | 'estimate' | null;
  /**
   * When cost_so_far_usd was true: source 'agent', when the agent's ledger
   * computed it (heartbeat cost_as_of; else when the heartbeat brought it);
   * source 'estimate', now. Null with no run. Absent from older APIs.
   */
  cost_so_far_as_of?: IsoTime | null;
  created_at: IsoTime;
  updated_at: IsoTime;
}

// GET /v1/projects/{project}/clouds -> List<Cloud>
// POST /v1/projects/{project}/clouds  (creates a draft; nothing is deployed)
export interface CloudCreateRequest {
  name: string;
  kind: CloudKind;
  /** Required for byo (unless linode_connection_id is given); hosted clouds use Wavey's agent. */
  agent_id?: string;
  /**
   * A byo cloud in the Linode account of this verified connection, run by the
   * Wavey-managed agent the token is sealed to (agent_id is then that agent).
   */
  linode_connection_id?: string;
  topology: CloudTopology;
  /** Default DEFAULT_CAPS; the API may lower them per org. */
  caps?: Partial<CloudCaps>;
}

// GET /v1/projects/{project}/clouds/{cloud} -> Cloud
// PATCH /v1/projects/{project}/clouds/{cloud} -> CloudUpdateResponse
export interface CloudUpdateRequest {
  /**
   * Changed caps (fields left out keep their value). Staff may set any; others
   * up to the project's cloud cap overrides (QuotaResponse.cloud_caps), else
   * DEFAULT_CAPS. Refused when the topology's ceiling, or a deployed cloud's
   * current hourly price, would no longer fit. A deployed cloud's agent gets
   * the new caps with a policy job. Records a `caps_changed` event.
   */
  caps?: Partial<CloudCaps>;
  /**
   * Move the cloud to another agent (wave 9): e.g. after its agent was
   * revoked, the way back without a new cloud. Only while the cloud is
   * `down`, or a `draft` or (since wave 10) `failed` cloud with no run (no
   * run, no instances; else 409 conflict, CloudMoveRefusedDetails: a running
   * cloud never moves), with no job, and
   * only by a whole-project caller (a token limited to one cloud: 403). The
   * kind rules of cloudCreate: a byo cloud moves to an active agent of the
   * project's org (with `linode_connection_id: null` when it leaves a
   * connection); a hosted cloud to an active Wavey-hosted agent, by staff
   * only. The topology must fit the new agent's default kit. Records a
   * `cloud_moved` event (CloudMovedEventData). The same agent and connection
   * again changes nothing.
   */
  agent_id?: string;
  /**
   * Move a byo cloud onto this verified Linode connection of the project's
   * org (wave 9), run by the Wavey-managed agent its token is sealed to
   * (agent_id may be left out, or must be that agent): refused as cloudCreate
   * refuses an unusable connection (400 invalid_body or, for its managed
   * agent, 503, with LinodeConnectionUnusableDetails). The cloud's hourly cap is
   * lowered to the connection's max_hourly_usd, as at creation. Null with
   * agent_id: leave the connection for the org's own agent. The same rules
   * of state as agent_id.
   */
  linode_connection_id?: string | null;
}

/** `details` of the 409 refusing to move a cloud that is not down, or draft or (wave 10) failed without a run (wave 9). */
export interface CloudMoveRefusedDetails {
  reason: 'cloud_not_movable';
  status: CloudStatus;
  /** The run a draft or failed cloud keeps (a deploy that started: its instances may exist); null otherwise. */
  run_id: string | null;
}

/** `data` of a `cloud_moved` event (wave 9): who moved the cloud, from where and to where. */
export interface CloudMovedEventData {
  /** The user id, or `key:<key id>` for an API key. */
  by: string;
  before: { agent_id: string | null; agent_name: string | null; agent_revoked: boolean; linode_connection_id: string | null };
  after: { agent_id: string; agent_name: string; linode_connection_id: string | null };
  /** When the move changed the caps (a connection's lower hourly cap, or caps in the same request). */
  caps_before?: CloudCaps;
  caps?: CloudCaps;
}

/**
 * The cloud after the change (its fields at the top level, as before), plus
 * the policy job queued to give a deployed cloud's agent the new caps: null
 * when none was queued (not deployed, or nothing changed). Always sent by
 * the API (absent only from older APIs).
 */
export type CloudUpdateResponse = Cloud & { job?: Job | null };

// DELETE /v1/projects/{project}/clouds/{cloud} -> Deleted (only when draft, down or failed)

/** Returned by deploy, scale, upgrade, teardown, capacity and autoscale changes that queue a job. */
export interface CloudJobResponse {
  cloud: Cloud;
  job: Job;
}

// POST .../clouds/{cloud}/deploy -> CloudJobResponse
export interface CloudDeployRequest {
  /** Kit id; default the current recommended kit. */
  kit?: string;
  /**
   * Default 4 for BYO/lab clouds (1..MAX_WATCHDOG_HOURS whole hours).
   * Hosted production clouds (`kind === 'hosted'`) may pass `null` or `0` for
   * an indefinite deployment with no lab watchdog.
   */
  watchdog_hours?: number | null;
}

// POST .../clouds/{cloud}/deploy/check -> CloudDeployCheckResponse   (wave 7)
// The same body, auth and checks as the deploy (the cloud's status and job,
// the body, the agent's limit, the kit and topology, the Linode connection),
// and nothing is written or queued. A refusal answers exactly as the deploy
// would (the same code, status, message and details); 200 means the deploy
// with this body would be queued now (unless something changes meanwhile).
// A separate path, not a flag on the deploy: an older API answers it 404
// instead of queueing a real deploy.
export interface CloudDeployCheckResponse {
  /** Always true: a deploy with this body would be queued. */
  ok: true;
  cloud_id: string;
  /** What the deploy would run with: the asked watchdog_hours (null/0 for indefinite hosted), else the default. */
  watchdog_hours: number | null;
  /** The kit it would run (the asked one, else the default kit), as the cloud's agent reports it. */
  kit: KitRef;
  /** Streams of the project on no cloud that the deploy would place on this cloud (ids). */
  streams_to_place: string[];
  /**
   * The same streams with their names (wave 8), in the same order (by id),
   * so a client can name them without another read. A separate field, as
   * clients of wave 7 check that streams_to_place holds strings. Absent from
   * older APIs: fall back to streams_to_place (ids).
   */
  streams_to_place_named?: DeployCheckStream[];
}

/** A stream a deploy would place on the cloud (CloudDeployCheckResponse.streams_to_place_named). */
export interface DeployCheckStream {
  id: string;
  name: string;
}

/**
 * `details` of the 400 `invalid_body` for a deploy whose watchdog_hours (or
 * the default 4) is beyond the cloud's agent's reported max_watchdog_hours
 * (wave 6). The code stays `invalid_body`, as WatchdogLimitDetails (6.5):
 * `details` is this object and the list is its `problems` (one: the
 * message). A client that only accepts a list falls back to `message`.
 */
export interface AgentWatchdogLimitDetails {
  reason: 'beyond_agent_limit';
  /** The deploy's watchdog_hours (the default 4 when it gave none). */
  watchdog_hours: number;
  /** The agent's reported limit (Agent.max_watchdog_hours, Cloud.agent_max_watchdog_hours): the most a deploy may ask. */
  max_watchdog_hours: number;
  agent_id: string;
  agent_name: string;
  /** The problems, as invalid_body's list (one: the message). */
  problems: string[];
}

/** Whether an error's `details` is AgentWatchdogLimitDetails (a deploy beyond the agent's limit). */
export function isAgentWatchdogLimitDetails(details: unknown): details is AgentWatchdogLimitDetails {
  if (typeof details !== 'object' || details === null || Array.isArray(details)) return false;
  const d = details as Record<string, unknown>;
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  return (
    d['reason'] === 'beyond_agent_limit' &&
    num(d['watchdog_hours']) &&
    num(d['max_watchdog_hours']) &&
    typeof d['agent_id'] === 'string' &&
    typeof d['agent_name'] === 'string' &&
    Array.isArray(d['problems']) &&
    d['problems'].every((x) => typeof x === 'string')
  );
}

// POST /v1/admin/clouds/{cloud}/mark-down -> CloudMarkDownResponse  (staff)
// For a cloud whose agent is gone and whose instances were removed by hand:
// status down, run_id null, hourly_usd 0; its live streams end as after a
// teardown; queued, claimed and running jobs are cancelled; its nodes,
// publisher admissions and run DNS records are dropped; a `cloud_down` event
// records who and why (data: by, reason, was, run_id, cancelled_jobs, and
// since wave 9 by_role 'staff' and removed_by_wavey). Refused (409) while a
// hosted region points at the cloud. The answer is the Cloud (as before) plus
// `marked_down` (wave 9).
export interface CloudMarkDownRequest {
  /** Why, for the record (1..500 characters). */
  reason: string;
}

/**
 * Why no job can run on a cloud (wave 9): its agent was revoked
 * (DELETE /v1/agents/{id}), or it has none (no agent_id, or an agent that no
 * longer exists).
 */
export type AgentGoneReason = 'agent_revoked' | 'no_agent';

/**
 * Who may mark a cloud down once its agent is gone (wave 9):
 * - 'owner': a byo cloud on the org's own agent (no Linode connection): the
 *   org's owners and admins, with POST .../clouds/{c}/mark-down, after
 *   removing the instances in their own Linode account;
 * - 'staff': a Wavey Cloud (hosted) cloud, or a byo cloud on a Linode
 *   connection (Wavey's managed agent holds that token): only Wavey staff,
 *   POST /v1/admin/clouds/{c}/mark-down (ask support).
 */
export type MarkDownBy = 'owner' | 'staff';

/**
 * `details` of the 409 `conflict` refusing work on a cloud whose agent is
 * revoked or missing (wave 9): no route queues a job no agent will run. The
 * deploy, its check, scale, upgrade, teardown and load test; a capacity,
 * autoscale or caps change of a deployed cloud (which would queue a policy
 * job); a publisher admission (which would queue an allow job). The message
 * starts "the cloud has no agent" (as before wave 9 for the deploy, its check
 * and the upgrade) and says what to do. Tell this case apart by
 * `details.reason`.
 */
export interface AgentGoneDetails {
  reason: AgentGoneReason;
  /** The revoked agent (agt_…); null for 'no_agent' when the cloud names none. */
  agent_id: string | null;
  agent_name: string | null;
  /** Who may mark the cloud down once its instances are removed (MarkDownBy). */
  mark_down_by: MarkDownBy;
  /**
   * The mark-down to call: POST /v1/projects/{p}/clouds/{c}/mark-down for
   * 'owner', POST /v1/admin/clouds/{c}/mark-down for 'staff' (a non-staff
   * caller asks Wavey support).
   */
  mark_down_path: string;
  /** GET this (CloudMarkDownInfo) for what to remove in the Linode account first. */
  cleanup_path: string;
  /**
   * What to do next (wave 10), the same as the message says, so a client
   * need not read the cloud's status to choose (AgentGoneNextAction). Absent
   * from older APIs.
   */
  next_action?: AgentGoneNextAction;
}

/**
 * What to do with a cloud whose agent is gone (AgentGoneDetails.next_action,
 * CloudMarkDownInfo.next_action; wave 10). Every value names a request the
 * API then accepts for this cloud (given its body's own rules):
 * - 'mark_down': POST `mark_down_path` (for 'owner', once the instances are
 *   removed: org owners and admins signed in as a user; for 'staff' given
 *   only to Wavey staff). The cloud may have instances (deployed, or a run
 *   id kept), or it cannot move because a job is still open for the gone
 *   agent (the mark-down cancels it).
 * - 'move': PATCH the cloud with `agent_id` or `linode_connection_id`
 *   (cloudUpdate, CloudUpdateRequest; a whole-project caller): nothing of
 *   it is deployed and it has no run (down, or a draft or, since wave 10, a
 *   failed cloud with no run), and no job is open. A hosted cloud is 'move'
 *   to Wavey staff only.
 * - 'support': nothing this caller can do: Wavey staff mark the cloud down
 *   (a hosted cloud or one on a Linode connection), or move a hosted cloud;
 *   or a job held for the gone agent stops both the move and the owner's
 *   mark-down of a down cloud or a draft. Ask Wavey support.
 */
export type AgentGoneNextAction = 'mark_down' | 'move' | 'support';

/** Whether an error's `details` is AgentGoneDetails (wave 9). */
export function isAgentGoneDetails(details: unknown): details is AgentGoneDetails {
  if (typeof details !== 'object' || details === null || Array.isArray(details)) return false;
  const d = details as Record<string, unknown>;
  return (d['reason'] === 'agent_revoked' || d['reason'] === 'no_agent') && typeof d['mark_down_path'] === 'string' && typeof d['cleanup_path'] === 'string';
}

// POST /v1/projects/{project}/clouds/{cloud}/mark-down -> CloudMarkDownResponse   (wave 9)
// The owner's way back for a byo cloud on the org's own agent once that agent
// is revoked or gone: org owners and admins only, as a user (session or
// personal token; an API key's token gets 401, as on every user-only
// endpoint). It does exactly what
// the staff mark-down does (down, run_id null, jobs cancelled, nodes,
// admissions and run DNS records dropped, streams ended, `cloud_down` event
// with by, by_role 'owner' or 'admin', reason, instances_removed, run_id).
// FIRST remove the cloud's instances, firewall and VLANs in your own Linode
// account (GET .../mark-down lists them: delete by the run tag; or run the
// kit's `down` on the agent's host; or, since wave 10, the agent's sweep:
// CloudCleanup.sweep_command, then sweep_delete_command): Wavey cannot see
// that account and does not check. Refused:
// - 400 without `instances_removed: true` or without a reason;
// - 403 for an org member (details.reason 'not_org_admin');
// - 409 conflict (details.reason, OwnerMarkDownRefusal) for a hosted cloud
//   or a cloud on a Linode connection ('staff' marks those down), a cloud
//   whose agent is active (tear it down instead), or one with nothing to
//   mark down (down, or a draft without a run).
export interface CloudOwnerMarkDownRequest {
  /** Must be true: you removed the cloud's instances in your Linode account (Wavey cannot verify it). */
  instances_removed: true;
  /** Why, for the record (1..500 characters). */
  reason: string;
}

/** Why the owner mark-down is refused for a cloud (wave 9); also CloudMarkDownInfo.owner_mark_down.refusal. */
export type OwnerMarkDownRefusal = 'hosted_cloud' | 'managed_connection' | 'wavey_agent' | 'agent_active' | 'nothing_to_mark_down' | 'not_org_admin';

/** `details` of the owner mark-down's 409 (wave 9). */
export interface OwnerMarkDownRefusedDetails {
  reason: OwnerMarkDownRefusal;
  mark_down_by: MarkDownBy;
}

/** What a mark-down did (wave 9), beside the cloud in CloudMarkDownResponse. */
export interface CloudMarkedDown {
  /** The run the cloud had (its run_id is now null); also in the cloud_down event's data. */
  run_id: string | null;
  /** The cloud's status before. */
  was: CloudStatus;
  /** The queued, claimed and running jobs cancelled. */
  cancelled_jobs: string[];
  /** 'staff', or the owner's org role ('owner' or 'admin'). */
  by_role: 'staff' | 'owner' | 'admin';
  /** What Wavey removes itself (CloudCleanup.removed_by_wavey), e.g. 'dns: *.wv12345678.ntc.wavey.io'. */
  removed_by_wavey: string[];
  /** Always false: Wavey cannot see the Linode account, so it never checks that the instances are gone. */
  instances_verified_by_wavey: false;
}

/** The answer of both mark-downs: the cloud (now down), plus what was done (wave 9; absent from older APIs). */
export type CloudMarkDownResponse = Cloud & { marked_down?: CloudMarkedDown };

/**
 * The tags every run's lab carries, shared with every other run in the
 * Linode account (CloudCleanup.shared_tags; wave 10 names the list): never
 * delete by these alone. `needletail-deadline:<unix time>` is the lab
 * watchdog's deadline on each instance; the agent's sweep treats it as
 * shared too.
 */
export const LAB_SHARED_TAGS = ['needletail-qualification', 'needletail-role:*', 'needletail-site:*', 'needletail-deadline:*'] as const;

/**
 * What the lab of a run leaves in the Linode account, and what to delete by
 * hand when no agent can tear it down (wave 9). From the kit's lab tool
 * (scripts/linode-small-mesh-lab.py) and the agent's teardown sweep: every
 * instance (contributor, distributors, edges, load-test listener hosts) and
 * the lab's Cloud Firewall carry the run tag; each regional VLAN is labelled
 * after the run (VLANs carry no tags).
 */
export interface CloudCleanup {
  run_id: string;
  /** `needletail-small-mesh-<run id>`: delete every instance and firewall with this tag. It names this run only. */
  run_tag: string;
  /**
   * Tags the run's instances also carry, shared with every other run in the
   * account: `needletail-qualification` (instances and firewall),
   * `needletail-role:*`, `needletail-site:*`, `needletail-deadline:*` (the
   * lab watchdog's deadline; the agent's sweep treats it as shared too):
   * LAB_SHARED_TAGS, in that order. Never delete by these alone.
   */
  shared_tags: string[];
  /** `ntsm-<run id>-*`: the instances' labels (ntsm-<run id>-<node name>). */
  instance_label_pattern: string;
  /** `ntsm-<run id>`: the lab's Cloud Firewall (tagged needletail-qualification and the run tag). */
  firewall_label: string;
  /** `ntsm-<run id>-*`: the regional VLANs' labels; Linode keeps a VLAN after its last instance is deleted. */
  vlan_label_pattern: string;
  /** The VLANs the lab may have made: `ntsm-<run id>-<region>` for each region of the cloud's topology. */
  vlan_labels: string[];
  /**
   * What Wavey removes itself at the mark-down: the run's DNS records
   * (`dns: *.<run id>.ntc.wavey.io`) when the API manages DNS; empty when it
   * does not. Nothing in the Linode account.
   */
  removed_by_wavey: string[];
  /** The steps, in words, in order. */
  steps: string[];
  /**
   * The same steps, in the same order and with the same `text` (wave 10),
   * each marked with its kind, so a client can show or drop the API calls
   * and the commands without reading the text (CloudCleanupStep). Absent
   * from older APIs (use `steps`).
   */
  steps_detail?: CloudCleanupStep[];
  /**
   * The agent's sweep for this run, a dry run (wave 10): `wavey-agent sweep
   * --run <run id>` lists what the run left in the Linode account (instances
   * and the firewall with the exact run tag AND a label starting
   * `ntsm-<run id>-`, VLANs by that label) and deletes nothing. Run it where
   * the org's Linode token is: the agent's host if it still runs, or any
   * machine with the wavey-agent package and the token (LINODE_TOKEN, or
   * `--linode-token-file PATH`; never a token on the command line). Then
   * `sweep_delete_command`. Only for `mark_down_by: 'owner'` (the org's own
   * Linode account); null for 'staff' (Wavey removes those). Absent from
   * older APIs.
   */
  sweep_command?: string | null;
  /**
   * The same with `--yes` (wave 10): deletes what the dry run listed, and
   * exits 0 once nothing of the run is left; then mark the cloud down. Null
   * with `sweep_command`. Absent from older APIs.
   */
  sweep_delete_command?: string | null;
}

/**
 * CloudCleanupStep.kind (wave 10):
 * - 'linode': done by hand in the Linode account (Cloud Manager, or the
 *   Linode API with a token of that account);
 * - 'command': a command to run (the agent's sweep, whose exact commands
 *   are in `commands`; the kit's down, whose arguments depend on the host);
 * - 'api': a call to this API (`method` and `path`): the mark-down;
 * - 'note': nothing to do, something to know (the shared tags never to
 *   delete by, what Wavey removes itself).
 */
export type CloudCleanupStepKind = 'linode' | 'command' | 'api' | 'note';

/** One step of CloudCleanup.steps_detail (wave 10). */
export interface CloudCleanupStep {
  kind: CloudCleanupStepKind;
  /** The step in words: the same text as the step at this index of CloudCleanup.steps. */
  text: string;
  /** For 'command' steps whose commands are exact (the agent's sweep: the dry run, then --yes), in order. */
  commands?: string[];
  /** For 'api' steps: the request's method and path. */
  method?: 'GET' | 'POST';
  path?: string;
}

// GET /v1/projects/{project}/clouds/{cloud}/mark-down -> CloudMarkDownInfo   (wave 9)
// Read before a mark-down (the dashboard's guided mark-down, the CLI): who
// may mark the cloud down, whether this caller may, and what must be removed
// in the Linode account first. Any caller who can read the cloud; writes
// nothing.
export interface CloudMarkDownInfo {
  cloud_id: string;
  cloud_name: string;
  status: CloudStatus;
  kind: CloudKind;
  agent_id: string | null;
  agent_name: string | null;
  /** Why no job can run, or null while the cloud's agent is active (tear the cloud down instead). */
  agent_gone: AgentGoneReason | null;
  linode_connection_id: string | null;
  mark_down_by: MarkDownBy;
  /** The mark-down to call (as AgentGoneDetails.mark_down_path). */
  mark_down_path: string;
  /** Whether this caller may use the owner mark-down now, and if not why. */
  owner_mark_down: { allowed: boolean; refusal: OwnerMarkDownRefusal | null; message: string | null };
  /**
   * What to do next while the agent is gone, as the 409's
   * AgentGoneDetails.next_action would say to this caller (wave 10); null
   * while the agent is active (tear the cloud down instead). Absent from
   * older APIs.
   */
  next_action?: AgentGoneNextAction | null;
  /** What to remove in the Linode account; null when the cloud has no run (nothing was created). */
  cleanup: CloudCleanup | null;
}

// POST .../clouds/{cloud}/watchdog -> Cloud
// Moves the lab watchdog's deadline to `hours` from now (never earlier than
// it is; at most MAX_WATCHDOG_HOURS from now). Records a `watchdog_extended`
// event; the agent learns it from AgentHeartbeatResponse.watchdog_extensions
// (and AgentCloudContext.watchdog_deadline with its next job).
// Refused (400 invalid_body) beyond Cloud.watchdog_deadline_max, the run's
// start plus MAX_WATCHDOG_HOURS: the kit keeps no lab longer (and adds no
// listener servers to an older one). Nothing is clamped; ask for at most
// (watchdog_deadline_max - now) hours. That 400 carries WatchdogLimitDetails.
export interface CloudWatchdogRequest {
  /** 0.25..MAX_WATCHDOG_HOURS. */
  hours: number;
}

/**
 * `details` of the 400 `invalid_body` for an extension past
 * Cloud.watchdog_deadline_max. The code stays `invalid_body`; unlike most
 * invalid_body answers (whose `details` is the list of problems) `details`
 * is this object, and the list is its `problems`. A client that only
 * accepts a list falls back to `message`, which is `problems[0]`.
 */
export interface WatchdogLimitDetails {
  reason: 'beyond_lab_life';
  /** The run's start plus MAX_WATCHDOG_HOURS (as Cloud.watchdog_deadline_max). */
  watchdog_deadline_max: IsoTime;
  /** The most hours an extension may ask for now (rounded down to 0.01); 0 below the 0.25 h minimum. */
  max_hours: number;
  /** MAX_WATCHDOG_HOURS: how long a lab may live from its run's start. */
  lab_life_hours: number;
  /** The problems, as invalid_body's list (one: the message). */
  problems: string[];
}

/**
 * Whether an error's `details` is WatchdogLimitDetails (the 400 past the
 * lab's life): an object with reason 'beyond_lab_life', an ISO
 * watchdog_deadline_max, numeric max_hours and lab_life_hours, and a
 * `problems` list of strings. False for a problem list and anything else.
 */
export function isWatchdogLimitDetails(details: unknown): details is WatchdogLimitDetails {
  if (typeof details !== 'object' || details === null || Array.isArray(details)) return false;
  const d = details as Record<string, unknown>;
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  return (
    d['reason'] === 'beyond_lab_life' &&
    typeof d['watchdog_deadline_max'] === 'string' &&
    Number.isFinite(Date.parse(d['watchdog_deadline_max'])) &&
    num(d['max_hours']) &&
    num(d['lab_life_hours']) &&
    Array.isArray(d['problems']) &&
    d['problems'].every((x) => typeof x === 'string')
  );
}

// POST .../clouds/{cloud}/scale -> CloudJobResponse
// One region, or several in one job (`regions`). Several regions need an
// agent that reports capabilities.scale_regions (409 conflict with details.reason agent_outdated otherwise,
// details {capability: 'scale_regions', agent_id, agent_name}); a list of
// one region queues the same job as {region, edges}.
export type CloudScaleRequest = CloudScaleOneRequest | CloudScaleRegionsRequest;

// POST .../clouds/{cloud}/regions/{region}/power -> CloudJobResponse
export interface CloudRegionPowerRequest {
  /** True to wake or add the region; false to sleep (delete its Linodes to save cost). */
  enabled: boolean;
}

export interface CloudScaleOneRequest {
  region: string;
  /** Target edge count; must be within the region's edges_min..edges_max. */
  edges: number;
}

export interface CloudScaleRegionsRequest {
  /** Each a region of the cloud, at most once, edges within its edges_min..edges_max. */
  regions: ScaleTarget[];
}

// POST .../clouds/{cloud}/upgrade -> CloudJobResponse
export interface CloudUpgradeRequest {
  kit: string;
  /** Default 'all'. */
  tier?: UpgradeTier;
}

// POST .../clouds/{cloud}/teardown -> CloudJobResponse
export interface CloudTeardownRequest {
  /** Must equal the cloud's name, to avoid accidents. */
  confirm: string;
}

// GET .../clouds/{cloud}/capacity
export interface CapacityResponse {
  cloud_id: string;
  regions: RegionCapacity[];
  /** Current edge count per region (from telemetry), when deployed. */
  edges_now: Record<string, number>;
  hourly_usd_min: number;
  hourly_usd_max: number;
}

// PUT .../clouds/{cloud}/capacity  (the full list; queues a policy job when deployed)
export interface CapacityUpdateRequest {
  regions: RegionCapacity[];
}

export interface CapacityUpdateResponse extends CapacityResponse {
  job: Job | null;
}

// GET .../clouds/{cloud}/autoscale
export interface AutoscaleResponse {
  cloud_id: string;
  policies: AutoscalePolicy[];
}

// PUT .../clouds/{cloud}/autoscale  (one policy per region; queues a policy job when deployed)
export interface AutoscaleUpdateRequest {
  policies: Omit<AutoscalePolicy, 'updated_at'>[];
}

export interface AutoscaleUpdateResponse extends AutoscaleResponse {
  job: Job | null;
}

// GET .../clouds/{cloud}/live
export interface RegionQoe {
  region: string;
  listeners: number;
  by_lane: Partial<Record<Lane, number>>;
  latency_p50_ms?: number;
  latency_p99_ms?: number;
  first_audio_p50_ms?: number;
  loss_ppm?: number;
  /**
   * The REGION'S TOTAL, not per listener: the underruns of all its
   * listeners together over the last LIVE_QOE_WINDOW_S, divided by the
   * window's minutes, to 0.01. Two listeners with one underrun each in the
   * minute make 2. Divide by `listeners` for a rough per-listener rate.
   */
  underruns_per_min?: number;
  /**
   * The same rate of time paused (wave 4), also the REGION'S TOTAL, not per
   * listener: ms of silence while playing over the window
   * (ListenerStats.stall_ms deltas, summed over every listener that sends
   * it), divided by the window's minutes, to 0.01. Two listeners paused
   * 40 ms each in the minute make 80. Only listeners whose SDK sends
   * stall_ms count; null when none in the window did (older SDKs), never 0
   * for unknown. Absent from older APIs.
   */
  stall_ms_per_min?: number | null;
  /**
   * The listeners whose beacons stall_ms_per_min sums (wave 6): of
   * `listeners`, those whose SDK sent stall_ms in the window. 0 when
   * stall_ms_per_min is null. Below `listeners` (and above 0), the rate
   * counts some listeners and the others' pauses have no known length
   * ("length unknown for some"); equal to it, every listener's. Absent from
   * older APIs.
   */
  stall_ms_listeners?: number;
}

/**
 * A listener count from its two sources. Edges count their own HLS/UDP
 * sessions per node and miss some readers (tail-mode LL-HLS), so the count
 * shown is the larger of the beaconing sessions and the snapshot.
 */
export interface ListenerCount {
  /** max(sessions, snapshot): what the dashboard shows. */
  listeners: number;
  /** Listener sessions that beaconed in the last LIVE_LISTENER_WINDOW_S. */
  sessions: number;
  /** The agent snapshot's count; null when the snapshot has none for this row. */
  snapshot: number | null;
}

export interface RegionListenerCount extends ListenerCount {
  region: string;
  /** Beaconing sessions per lane. */
  by_lane: Partial<Record<Lane, number>>;
}

export interface LiveListeners extends ListenerCount {
  /** LIVE_LISTENER_WINDOW_S: how recent a beacon must be. */
  window_s: number;
  by_region: RegionListenerCount[];
}

/** A project stream placed on this cloud (snapshot streams with no project stream are left out). */
export interface LiveStreamState extends ListenerCount {
  stream_id: string;
  name: string;
  mesh_stream_id: string;
  /** Live in the latest snapshot (the stream's status when there is no snapshot). */
  live: boolean;
}

export interface LiveResponse {
  cloud_id: string;
  /** Latest agent snapshot; null before the first one. */
  snapshot: CloudSnapshot | null;
  /** Age of the snapshot, ms; the dashboard shows stale beyond 15 s. */
  age_ms: number | null;
  stale: boolean;
  /** Listener-side QoE from SDK beacons, last LIVE_QOE_WINDOW_S, per region. */
  qoe: RegionQoe[];
  agent_online: boolean;
  /** The same QoE over all regions at once (region "*"; a true p99); absent with no beacons. */
  qoe_all?: RegionQoe;
  /** LIVE_QOE_WINDOW_S. */
  qoe_window_s?: number;
  /** Listeners now: beaconing sessions and the snapshot, per region. */
  listeners?: LiveListeners;
  /** The project's streams on this cloud, with listeners. */
  streams?: LiveStreamState[];
}

// GET .../clouds/{cloud}/metrics?series=listeners,p99&region=&from=&to=&step=
export interface MetricsQuery {
  /**
   * Comma-separated in the query string; absent: `listeners`. An empty
   * list (`series=` in the query string, wave 6) asks for no series: the
   * answer has `series: []` and still `stalls` and `stalls_by_region` (and
   * `stall_series` when asked), and no series is read. The same holds for
   * stream and hosted metrics. Older APIs answer the same (no series) but
   * still read them.
   */
  series: MetricSeriesName[];
  region?: string;
  /** ms since epoch; default now - 1 h. */
  from?: number;
  /** ms since epoch; default now. */
  to?: number;
  /** Seconds per point: 10 (live, last 6 h) or 60 and up (minute rollups). */
  step?: number;
  /**
   * One stream's series (a stream of the project, by id or name), from its
   * listeners' beacons on this cloud: only STREAM_METRIC_SERIES, and only the
   * last STREAM_METRICS_WINDOW_S (older points are null).
   */
  stream?: string;
  /**
   * Stall series (STALL_METRIC_SERIES: underruns, stall_ms), comma-separated
   * in the query string; answered in the response's `stall_series`. 400 on
   * another name. Ignored by APIs before wave 3.
   */
  stall_series?: StallMetricSeriesName[];
}

export interface MetricsResponse {
  /** Set with MetricsQuery.stream. */
  stream_id?: string;
  cloud_id: string;
  from_ms: number;
  to_ms: number;
  step_s: number;
  series: MetricSeries[];
  /**
   * Sent when stall_series was asked: per region (or all) from the 10 s points
   * (last 6 h) or the minute rollups (older; null before wave 3's migration);
   * with `stream`, that stream's listeners (scope 'stream', last 30 minutes).
   */
  stall_series?: StallSeries[];
  /**
   * The stalls of EVERY listener session on the cloud (wave 5), the same
   * shape and rules as StreamMetricsResponse.stalls: over the asked range
   * within the last STREAM_METRICS_WINDOW_S, in `region` when given, the
   * counts distinct sessions over the span. For "N of M paused" for a whole
   * cloud. On a Wavey hosted cloud (staff) it covers every tenant's
   * listeners, as the cloud's series do. With `stream`, that stream's own
   * (equal to its stream metrics' `stalls`). Always sent since wave 5,
   * whatever series were asked; absent from older APIs.
   */
  stalls?: StallSummary;
  /**
   * `stalls` split by region (wave 6), from the same read: one entry per
   * region with a listener session in the span (none: empty), by region
   * name; with `region`, that region's entry alone. Each entry has the same
   * shape and rules as `stalls`, over that region's beacons. With `stream`,
   * that stream's listeners per region. Always sent with `stalls`; absent
   * from older APIs (read one region at a time there).
   */
  stalls_by_region?: RegionStallSummary[];
}

// GET .../clouds/{cloud}/nodes -> List<CloudNode>
export interface CloudNode {
  name: string;
  role: NodeRole;
  region: string;
  site: string;
  plan: string;
  linode_id: number | null;
  ipv4: string | null;
  state: NodeState;
  build: string | null;
  cpu?: number;
  tx_bps?: number;
  rx_bps?: number;
  uptime_s?: number;
  listeners?: number;
  updated_at: IsoTime;
}

// GET .../clouds/{cloud}/events?kind=&severity=&since=&until=&job_id=
// Every event with that cloud_id, whichever project it is of (wave 8, 11.5,
// documented): on a Wavey hosted (shared) cloud that is every tenant's
// events. Only the cloud's own project can read it at all ({cloud} resolves
// within the caller's project, as every cloud endpoint): on Wavey Cloud that
// is Wavey's staff project, and a tenant gets 404 for the hosted cloud, whose
// id it is never given (its own events there have cloud_id null in the
// project read, ProjectEvent). Each event carries its project_id; the
// project read (GET /v1/projects/{p}/events) lists the project's own only.
export type EventKind =
  | WebhookEventName
  | 'job_queued'
  | 'job_started'
  | 'job_finished'
  | 'job_failed'
  | 'agent_online'
  | 'agent_offline'
  | 'capacity_changed'
  | 'autoscale_changed'
  | 'caps_changed'
  | 'cloud_moved'
  | 'watchdog_extended'
  | 'watchdog_extension_refused'
  | 'spend_cap';

/**
 * `data` of a `watchdog_extension_refused` event (posted by the agent, at
 * most once per run and requested deadline): why the lab's watchdog did not
 * move to a user's extension. Cloud.watchdog_deadline then shows the
 * deadline the agent kept (source 'agent') and
 * Cloud.watchdog_requested_deadline the refused one.
 */
export interface WatchdogExtensionRefusedData {
  run_id: string;
  /** The extension's deadline (WatchdogExtension.deadline). */
  requested: IsoTime;
  /** The deadline the lab keeps. */
  deadline: IsoTime | null;
  /**
   * A WatchdogRefusalReason, or another short code.
   */
  reason: WatchdogRefusalReason | (string & {});
  /**
   * With reason 'beyond_agent_limit' (wave 4): the agent's limit in hours,
   * so a reader can say "this agent keeps a cloud at most 4 h". The agent may
   * send it; otherwise the API adds the agent's reported
   * AgentCapabilities.max_watchdog_hours when it has one. Absent otherwise.
   * Since wave 6 the event's `message` names it too, for clients that show
   * only the message: the API keeps the agent's text and appends " (this
   * agent keeps a cloud at most N h)" unless the text already says N h.
   */
  max_watchdog_hours?: number;
}

/**
 * `data` of a `scale_up` / `scale_down` event the API emits when a scale
 * job finishes: one per region that changed (ScaleResult, or each entry of
 * ScaleResult.regions).
 */
export interface ScaleEventData {
  job_id: string;
  region: string;
  from_edges: number;
  to_edges: number;
  /** Memory warming of the edges created, when the agent reported it. */
  warm?: WarmMemoryResult;
  /**
   * Set when the job failed or was cancelled after changing this region
   * (a partial ScaleResult): true, with the job's status in job_status.
   */
  partial?: true;
  job_status?: 'failed' | 'cancelled';
  /**
   * The cloud's price per hour after the finish (wave 4): the agent's
   * AgentJobFinishRequest.cloud.hourly_usd when it sent one (also for a
   * failed or cancelled job), else the price the cloud had. Absent from
   * events of older APIs.
   */
  hourly_usd?: number;
}

/**
 * Why an agent kept a lab's deadline (WatchdogExtensionRefusedData.reason,
 * Cloud.watchdog_refusal_reason):
 * - 'past': the requested time had already passed;
 * - 'beyond_lab_life': more than MAX_WATCHDOG_HOURS after the run started
 *   (the kit's limit);
 * - 'beyond_agent_limit': more than the agent's own max_watchdog_hours from
 *   now (the longest that agent keeps a cloud);
 * - 'spend_cap': the run would then pass the spend cap (the agent's, or its
 *   Linode connection's);
 * - 'no_connection_token': the agent does not hold the cloud's Linode
 *   connection token, so it cannot keep the lab.
 */
export type WatchdogRefusalReason = 'past' | 'beyond_lab_life' | 'beyond_agent_limit' | 'spend_cap' | 'no_connection_token';

/** Every WatchdogRefusalReason, in the order above. */
export const WATCHDOG_REFUSAL_REASONS: readonly WatchdogRefusalReason[] = ['past', 'beyond_lab_life', 'beyond_agent_limit', 'spend_cap', 'no_connection_token'];

export interface CloudEvent {
  id: string;
  org_id: string;
  project_id: string;
  cloud_id: string | null;
  kind: EventKind;
  severity: AlertSeverity;
  message: string;
  data: Record<string, unknown> | null;
  at: IsoTime;
}

export interface EventsQuery {
  kind?: EventKind;
  severity?: AlertSeverity;
  /**
   * Only events at or after this time: an ISO time, or (wave 5) ms since
   * the epoch, as metrics' from/to. 400 when neither (since wave 5; older
   * APIs compared the text as given).
   */
  since?: IsoTime | number;
  /**
   * Only events at or before this time (wave 6), in the same formats as
   * `since` (400 otherwise): with `since`, a job page bounds the read to the
   * job's started_at..finished_at. A time without milliseconds means .000,
   * so events later in that second are left out (pass ms, or the job's own
   * ISO time, which has them). Older APIs ignore it.
   */
  until?: IsoTime | number;
  /**
   * Only events whose data.job_id is this job (wave 5): the job's scale_up
   * / scale_down events (ScaleEventData), job_queued, job_started, job_finished /
   * job_failed, the alert of a failed job, cloud_deployed, cloud_down after
   * a teardown, upgrade_started / upgrade_finished, and the change events
   * that queued it (capacity_changed, autoscale_changed, caps_changed).
   * Older APIs ignore it.
   */
  job_id?: string;
  cursor?: string;
  limit?: number;
}

// GET .../clouds/{cloud}/logs?job=&node=&level=&after=
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogLine {
  /** Increasing per cloud; use as `after` to follow. */
  id: number;
  cloud_id: string;
  job_id: string | null;
  node: string | null;
  level: LogLevel;
  line: string;
  at: IsoTime;
}

export interface LogsQuery {
  job?: string;
  node?: string;
  level?: LogLevel;
  /** Only lines with id greater than this (follow mode). */
  after?: number;
  limit?: number;
}

export interface LogsResponse {
  items: LogLine[];
  /** Pass as `after` to get newer lines. */
  last_id: number | null;
}

/** A job status, or 'active' (queued, claimed and running). */
export type JobStatusFilter = JobStatus | 'active';

// GET .../clouds/{cloud}/jobs?status=&kind=&run_id= -> List<CloudJob>
export interface JobsQuery {
  /**
   * One status, 'active', or several (comma-separated in the query string;
   * an array here is joined with commas). 400 on an unknown status.
   */
  status?: JobStatusFilter | readonly JobStatusFilter[];
  kind?: JobKind;
  /**
   * The jobs of one run: Job.run_id, or (jobs from before it was recorded,
   * and a deploy that resumed a kept lab) the run its params, result or
   * kept lab name. 400 when not a run id. On the cloud's own list since
   * wave 3 (for tokens limited to one cloud); older APIs ignore it there.
   */
  run_id?: string;
  cursor?: string;
  limit?: number;
}

/** A job in the project-wide list, with its cloud's name. */
export type ProjectJob = Job & { cloud_name: string };

/**
 * A job in a cloud's own list (GET .../clouds/{c}/jobs) or read from it
 * (GET .../clouds/{c}/jobs/{job}), with the cloud's name as in the project
 * list (wave 4). Optional only because older APIs leave it out.
 */
export type CloudJob = Job & { cloud_name?: string };

// GET /v1/projects/{project}/jobs?cloud=&kind=&status=&run_id=&limit=&cursor= -> List<ProjectJob>, newest first
// GET /v1/projects/{project}/jobs/{job} -> ProjectJob
// Every cloud of the project; a token scoped to one cloud uses the cloud's own job list.
export interface ProjectJobsQuery extends JobsQuery {
  /** A cloud of the project, by id or name. */
  cloud?: string;
}

/**
 * An event in the project-wide list (wave 6), with its cloud's name: null
 * for an event of no cloud, and for one whose cloud is gone. An event of
 * the project on a cloud that is not its own (a stream's on a Wavey hosted
 * cloud) has cloud_id null too: that cloud is not named to the project, as
 * in StreamMetricsResponse.cloud_id.
 */
export type ProjectEvent = CloudEvent & { cloud_name: string | null };

// GET /v1/projects/{project}/events?cloud=&kind=&severity=&since=&until=&job_id=&limit=&cursor= -> List<ProjectEvent>, newest first (wave 6)
// Every event of the project: its clouds' and those of no cloud. Paged like
// cloud events. An API older than wave 6 answers this path 404 not_found
// ("no route for GET ..."), whoever asks: fall back to each cloud's own
// events there (where `until` is ignored too). isNoRouteError tells that 404
// from a missing project's (since wave 8 by details.reason 'no_route',
// NoRouteDetails; such an old API by its message).
//
// A token limited to one cloud (grants.cloud, not admin; wave 7, 10.5; 403
// before) gets ONLY the events of the project on its own cloud: the cloud
// filter is forced to that cloud, whatever the query says. Never an event of
// no cloud, of another cloud, or of another project on that cloud (a Wavey
// hosted cloud's tenants). `cloud=` may be left out, or name the token's own
// cloud by id or name; any other value answers 403 forbidden, without
// looking the value up (so other clouds' ids and names do not leak). A token
// whose cloud is not one of the project's gets 404, as on every cloud
// endpoint. The other filters and paging apply as for anyone.
export interface ProjectEventsQuery extends EventsQuery {
  /**
   * Only this cloud's events: a cloud of the project, by id or name (404
   * otherwise). For a token limited to one cloud: only that cloud (403
   * otherwise), and its events whether given or not.
   */
  cloud?: string;
}
