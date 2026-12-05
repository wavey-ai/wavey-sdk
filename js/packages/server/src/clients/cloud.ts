import {
  JOB_TERMINAL,
  type AutoscalePolicy,
  type AutoscaleResponse,
  type AutoscaleUpdateResponse,
  type CapacityResponse,
  type CapacityUpdateResponse,
  type Cloud,
  type CloudCreateRequest,
  type CloudDeployCheckResponse,
  type CloudDeployRequest,
  type CloudUpdateRequest,
  type CloudUpdateResponse,
  type CloudEvent,
  type CloudJob,
  type CloudJobResponse,
  type CloudMarkDownInfo,
  type CloudMarkDownResponse,
  type CloudNode,
  type Deleted,
  type EventsQuery,
  type Job,
  type JobsQuery,
  type LinodeConnectionAgent,
  type List,
  type ListQuery,
  type LiveResponse,
  type LogLine,
  type LogsQuery,
  type LogsResponse,
  type MetricsQuery,
  type MetricsResponse,
  type ProjectEvent,
  type ProjectEventsQuery,
  type ProjectJob,
  type ProjectJobsQuery,
  type RegionCapacity,
  type ScaleTarget,
  type UpgradeTier,
} from '@wavey/protocol';
import { WaveyApiError } from '../errors';
import { BaseClient } from './base';

export interface CloudStatus {
  cloud: Cloud;
  live: LiveResponse;
}

export interface WaitOptions {
  /** Poll interval, ms (default 2000). */
  intervalMs?: number;
  /** Give up after this long, ms (default 30 min). */
  timeoutMs?: number;
  onProgress?: (job: Job) => void;
  signal?: AbortSignal;
}

export interface TailOptions extends Omit<LogsQuery, 'after'> {
  /** Start after this line id; default: start with the first page the API returns. */
  after?: number;
  intervalMs?: number;
  signal?: AbortSignal;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });

/**
 * Clouds: a Needletail mesh on Linode, hosted by Wavey or in your own Linode
 * account (through your wavey-agent). Changes queue a job that the agent runs.
 */
export class CloudClient extends BaseClient {
  async list(query: ListQuery = {}, project?: string): Promise<List<Cloud>> {
    return this.transport.call('cloudList', { project: await this.project(project) }, { query });
  }

  /** Creates a draft; nothing is deployed until `deploy`. */
  async create(req: CloudCreateRequest, project?: string): Promise<Cloud> {
    return this.transport.call('cloudCreate', { project: await this.project(project) }, { body: req });
  }

  /**
   * The managed agent of a Linode connection of the project's org (wave 8),
   * with its watchdog limit (`max_watchdog_hours`), so a deploy's watchdog
   * can be chosen before a cloud on the connection exists. Works with an API
   * key; pass the connection id you were given (connections are listed to
   * user logins only). 404 for a connection of another org; an older API
   * rejects with 404 (`isNoRouteError`).
   */
  async connectionAgent(connection: string, project?: string): Promise<LinodeConnectionAgent> {
    return this.transport.call('projectLinodeConnectionAgent', { project: await this.project(project), connection });
  }

  async get(cloud: string, project?: string): Promise<Cloud> {
    return this.transport.call('cloudGet', { project: await this.project(project), cloud });
  }

  /** Deletes a cloud record that is draft, down or failed. */
  async delete(cloud: string, project?: string): Promise<Deleted> {
    return this.transport.call('cloudDelete', { project: await this.project(project), cloud });
  }

  /**
   * Deploys the cloud. `watchdog_hours` (default 4) above the agent's own
   * limit (`Cloud.agent_max_watchdog_hours`) is refused: 400 invalid_body
   * whose details pass isAgentWatchdogLimitDetails (wave 6).
   */
  async deploy(cloud: string, req: CloudDeployRequest = {}, project?: string): Promise<CloudJobResponse> {
    return this.transport.call('cloudDeploy', { project: await this.project(project), cloud }, { body: req });
  }

  /**
   * Runs every check of `deploy(cloud, req)` and queues nothing (wave 7):
   * resolves with what the deploy would run, or rejects with the error the
   * deploy would answer (the same code, message and details). An older API
   * answers 404 `not_found`.
   */
  async deployCheck(cloud: string, req: CloudDeployRequest = {}, project?: string): Promise<CloudDeployCheckResponse> {
    return this.transport.call('cloudDeployCheck', { project: await this.project(project), cloud }, { body: req });
  }

  /**
   * Sets a region's edge count (within its edges_min..edges_max), or several
   * regions' in one job: `scale(cloud, [{ region, edges }, ...])`. Scale-down
   * drains first. Several regions need an agent that reports scale_regions
   * (`Agent.scale_regions`); otherwise the API answers 409 `conflict` with `details.reason` `agent_outdated`.
   */
  async scale(cloud: string, region: string, edges: number, project?: string): Promise<CloudJobResponse>;
  async scale(cloud: string, regions: readonly ScaleTarget[], project?: string): Promise<CloudJobResponse>;
  async scale(cloud: string, regionOrTargets: string | readonly ScaleTarget[], edgesOrProject?: number | string, project?: string): Promise<CloudJobResponse> {
    if (typeof regionOrTargets === 'string') {
      if (typeof edgesOrProject !== 'number') throw new TypeError('scale(cloud, region, edges): edges must be a number');
      return this.transport.call('cloudScale', { project: await this.project(project), cloud }, { body: { region: regionOrTargets, edges: edgesOrProject } });
    }
    const p = typeof edgesOrProject === 'string' ? edgesOrProject : project;
    return this.transport.call('cloudScale', { project: await this.project(p), cloud }, { body: { regions: [...regionOrTargets] } });
  }

  /**
   * Sleeps (`enabled: false`, deleting Linodes to save hourly cost) or wakes/adds
   * (`enabled: true`) a non-origin region.
   */
  async regionPower(cloud: string, region: string, enabled: boolean, project?: string): Promise<CloudJobResponse> {
    return this.transport.call('cloudRegionPower', { project: await this.project(project), cloud, region }, { body: { enabled } });
  }

  /**
   * Changes the cloud's caps (fields left out keep their value), or (wave 9,
   * `agent_id` / `linode_connection_id`) moves a down cloud, or a draft with no
   * run, to another agent or Linode connection. The answer
   * is the cloud, plus `job`: the policy job queued for a deployed cloud's
   * agent, or null.
   */
  async update(cloud: string, req: CloudUpdateRequest, project?: string): Promise<CloudUpdateResponse> {
    return this.transport.call('cloudUpdate', { project: await this.project(project), cloud }, { body: req });
  }

  /**
   * Keeps the lab running: moves its watchdog to `hours` from now (0.25 to
   * 6; never earlier than it is, never past `Cloud.watchdog_deadline_max`).
   */
  async watchdog(cloud: string, hours: number, project?: string): Promise<Cloud> {
    return this.transport.call('cloudWatchdog', { project: await this.project(project), cloud }, { body: { hours } });
  }

  /** Jobs of every cloud of the project, newest first, each with its cloud's name (status may be 'active' or a list). */
  async projectJobs(query: ProjectJobsQuery = {}, project?: string): Promise<List<ProjectJob>> {
    return this.transport.call('projectJobs', { project: await this.project(project) }, { query });
  }

  /**
   * Events of every cloud of the project (and of none), newest first, each
   * with `cloud_name` (wave 6): filter with `job_id`, `since`, `until`,
   * `kind`, `severity` and `cloud`, as a cloud's events. A token limited to
   * one cloud gets that cloud's events alone (wave 7; `cloud` may only name
   * it, else 403; 403 for any such token before). An API older than wave 6
   * rejects with 404 `not_found` ("no route for ..."; `isNoRouteError(e)`
   * tells it from a missing project): read each cloud's `events` there.
   */
  async projectEvents(query: ProjectEventsQuery = {}, project?: string): Promise<List<ProjectEvent>> {
    return this.transport.call('projectEvents', { project: await this.project(project) }, { query });
  }

  /** One job of any cloud of the project, with its cloud's name. */
  async projectJob(job: string, project?: string): Promise<ProjectJob> {
    return this.transport.call('projectJobGet', { project: await this.project(project), job });
  }

  /** Rolling upgrade to a kit, tier by tier. */
  async upgrade(cloud: string, kit: string, tier?: UpgradeTier, project?: string): Promise<CloudJobResponse> {
    return this.transport.call(
      'cloudUpgrade',
      { project: await this.project(project), cloud },
      { body: { kit, ...(tier !== undefined ? { tier } : {}) } },
    );
  }

  /**
   * Tears the cloud down. `confirm` must equal the cloud's name. A cloud
   * whose agent is revoked or missing is refused (wave 9): 409 `conflict`
   * whose details pass isAgentGoneDetails; then `markDownInfo` and
   * `markDown`.
   */
  async teardown(cloud: string, confirm: string, project?: string): Promise<CloudJobResponse> {
    return this.transport.call('cloudTeardown', { project: await this.project(project), cloud }, { body: { confirm } });
  }

  /**
   * Who may mark the cloud down once its agent is gone (`mark_down_by`,
   * `owner_mark_down`) and what to remove in the Linode account first
   * (`cleanup`: run tag, label patterns, firewall, VLANs, steps; wave 9).
   * Writes nothing. An older API rejects with 404 (`isNoRouteError`).
   */
  async markDownInfo(cloud: string, project?: string): Promise<CloudMarkDownInfo> {
    return this.transport.call('cloudMarkDownInfo', { project: await this.project(project), cloud });
  }

  /**
   * The owner's mark-down (wave 9): a byo cloud on the org's own agent, once
   * that agent is revoked or gone and you removed its instances in your own
   * Linode account (Wavey cannot check). Org owners and admins only, with a
   * user login (a personal token): an API key gets 401. Hosted clouds and
   * clouds on a Linode connection are marked down by Wavey staff.
   */
  async markDown(cloud: string, reason: string, project?: string): Promise<CloudMarkDownResponse> {
    return this.transport.call('cloudMarkDown', { project: await this.project(project), cloud }, { body: { instances_removed: true, reason } });
  }

  async getCapacity(cloud: string, project?: string): Promise<CapacityResponse> {
    return this.transport.call('capacityGet', { project: await this.project(project), cloud });
  }

  /** Sets provisioned capacity (the full region list). */
  async setCapacity(cloud: string, regions: RegionCapacity[], project?: string): Promise<CapacityUpdateResponse> {
    return this.transport.call('capacityPut', { project: await this.project(project), cloud }, { body: { regions } });
  }

  async getAutoscale(cloud: string, project?: string): Promise<AutoscaleResponse> {
    return this.transport.call('autoscaleGet', { project: await this.project(project), cloud });
  }

  /** Sets autoscaling policies (one per region). */
  async setAutoscale(cloud: string, policies: Omit<AutoscalePolicy, 'updated_at'>[], project?: string): Promise<AutoscaleUpdateResponse> {
    return this.transport.call('autoscalePut', { project: await this.project(project), cloud }, { body: { policies } });
  }

  /** Latest snapshot and listener QoE. */
  async live(cloud: string, project?: string): Promise<LiveResponse> {
    return this.transport.call('cloudLive', { project: await this.project(project), cloud });
  }

  /** The cloud record and its live state together. */
  async status(cloud: string, project?: string): Promise<CloudStatus> {
    const p = await this.project(project);
    const [c, live] = await Promise.all([this.get(cloud, p), this.live(cloud, p)]);
    return { cloud: c, live };
  }

  async metrics(cloud: string, query: MetricsQuery, project?: string): Promise<MetricsResponse> {
    return this.transport.call('cloudMetrics', { project: await this.project(project), cloud }, { query });
  }

  async nodes(cloud: string, query: ListQuery = {}, project?: string): Promise<List<CloudNode>> {
    return this.transport.call('cloudNodes', { project: await this.project(project), cloud }, { query });
  }

  async events(cloud: string, query: EventsQuery = {}, project?: string): Promise<List<CloudEvent>> {
    return this.transport.call('cloudEvents', { project: await this.project(project), cloud }, { query });
  }

  async logs(cloud: string, query: LogsQuery = {}, project?: string): Promise<LogsResponse> {
    return this.transport.call('cloudLogs', { project: await this.project(project), cloud }, { query });
  }

  /** Follows the log: yields new lines as they arrive until the signal aborts. */
  async *tailLogs(cloud: string, options: TailOptions = {}, project?: string): AsyncGenerator<LogLine> {
    const p = await this.project(project);
    const { after, intervalMs = 2000, signal, ...filters } = options;
    let last = after;
    for (;;) {
      if (signal?.aborted) return;
      const res = await this.logs(cloud, { ...filters, ...(last !== undefined ? { after: last } : {}) }, p);
      for (const line of res.items) {
        if (last === undefined || line.id > last) yield line;
      }
      if (res.last_id !== null) last = Math.max(last ?? res.last_id, res.last_id);
      try {
        await sleep(intervalMs, signal);
      } catch {
        return;
      }
    }
  }

  /** The cloud's jobs, newest first, each with `cloud_name` (wave 4). */
  async jobs(cloud: string, query: JobsQuery = {}, project?: string): Promise<List<CloudJob>> {
    return this.transport.call('cloudJobs', { project: await this.project(project), cloud }, { query });
  }

  async job(cloud: string, job: string, project?: string): Promise<CloudJob> {
    return this.transport.call('cloudJobGet', { project: await this.project(project), cloud, job });
  }

  async cancelJob(cloud: string, job: string, project?: string): Promise<Job> {
    return this.transport.call('cloudJobCancel', { project: await this.project(project), cloud, job });
  }

  /** Polls a job until it succeeds, fails or is cancelled. Returns the final job (does not throw on failure). */
  async waitForJob(cloud: string, job: string, options: WaitOptions = {}, project?: string): Promise<Job> {
    const p = await this.project(project);
    const deadline = Date.now() + (options.timeoutMs ?? 30 * 60_000);
    let lastSeen = '';
    for (;;) {
      const j = await this.job(cloud, job, p);
      const seen = JSON.stringify([j.status, j.progress]);
      if (seen !== lastSeen) {
        lastSeen = seen;
        options.onProgress?.(j);
      }
      if (JOB_TERMINAL.has(j.status)) return j;
      if (Date.now() > deadline) throw new WaveyApiError('timeout', `job ${job} still ${j.status} after waiting`, 0);
      await sleep(options.intervalMs ?? 2000, options.signal);
    }
  }
}
