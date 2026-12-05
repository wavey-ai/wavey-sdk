// publish(url, token, options): ask the API where to send, then run the mesh
// kit's native AEP1 sender to the contributor's ingest, restarting it on
// exit, renewing the ingest admission before it lapses, and reporting stats.

import { access, constants } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Codec, IngestTarget, PublishRequest, PublishResponse } from '@wavey/protocol';
import { buildSenderPlan } from './plan';
import type { SenderReport } from './report';
import { senderArgs, type SenderPlan, type SyntheticSignal } from './sender-args';
import { requestPublish, type FetchLike } from './session';
import { prepareSource, type PreparedSource, type SourceKind } from './source';
import { SenderSupervisor, type BackoffOptions } from './supervisor';

export const SENDER_ENV = 'WAVEY_AEP1_SENDER';
export const DEFAULT_SENDER = join(homedir(), 'wavey.ai/cloud-kit/av-contrib/target/x86_64-unknown-linux-gnu/release/aep1-48k-probe');
/** Each sender run lasts this long before it is restarted (the sender needs a duration). */
export const SEGMENT_S = 24 * 3600;

export interface PublishOptions {
  source: SourceKind;
  /** For source 'file'. */
  path?: string;
  /** For source 'synthetic' (default 'decorrelated'). */
  synthetic?: SyntheticSignal;
  /** Must match the stream's codec; default the stream's. */
  codec?: Codec;
  /** Samples per frame/epoch at 48 kHz; default the API's epoch_samples. */
  frameSamples?: number;
  /** Opus only, b/s; default the stream's bitrate. */
  bitrate?: number;
  /** Stream name; default the token's grant. */
  stream?: string;
  /** Sender binary; default WAVEY_AEP1_SENDER, else the cloud kit's build. */
  sender?: string;
  /** Stop after this many seconds; default run until stop(). */
  durationS?: number;
  /** AEP1 group id when the stream's mesh id is not one. */
  groupId?: number;
  repairPercent?: number;
  /** Public address to admit when the API cannot see it (proxies). */
  sourceIp?: string;
  /** Specific edge node names to distribute this stream to (e.g. ["lon-edge-1", "tok-edge-1"]). Pass [] to reset to all edges. */
  edges?: string[];
  /** Specific Wavey regions to distribute this stream to (e.g. ["gb-lon", "ap-northeast"]). Pass [] to reset to all regions. */
  regions?: string[];
  backoff?: BackoffOptions;
  /** Stats event interval, ms (default 5000). */
  statsIntervalMs?: number;
  fetch?: FetchLike;
  workDir?: string;
  stdin?: NodeJS.ReadableStream;
  readyTimeoutMs?: number;
}

export type PublicationState = 'sending' | 'restarting' | 'stopped' | 'failed';

export interface PublisherStats {
  state: PublicationState;
  stream: string;
  codec: Codec;
  target: string;
  /** Sender runs started (1 + restarts). */
  runs: number;
  restarts: number;
  /** Seconds the current sender has run. */
  uptime_s: number;
  /** Sums over finished runs (the sender reports when each run ends). */
  totals: { epochs: number; source_datagrams: number; repair_datagrams: number; wire_bytes: number; sent_s: number };
  /** The last finished run's report. */
  last_report: SenderReport | null;
}

export interface PublicationEvents {
  state: [PublicationState];
  stats: [PublisherStats];
  report: [SenderReport];
  log: [line: string];
  error: [Error];
}

const VERSION = '0.0.0';

export async function resolveSender(explicit?: string): Promise<string> {
  const path = explicit ?? process.env[SENDER_ENV] ?? DEFAULT_SENDER;
  try {
    await access(path, constants.X_OK);
  } catch {
    throw new Error(`AEP1 sender not found or not executable: ${path} (build av-contrib's aep1-48k-probe, or set ${SENDER_ENV})`);
  }
  return path;
}

/**
 * When to renew the ingest admission: halfway to its expiry (at least 10 s
 * from now). The API extends an admission only near its end and the agent
 * then needs time to re-open the firewall, so halving reaches that window
 * with most of the remaining time still in hand, whatever the API's TTL.
 */
export function renewDelayMs(expiresMs: number, nowMs: number): number {
  return Math.max(10_000, Math.floor((expiresMs - nowMs) / 2));
}

export class Publication extends EventEmitter<PublicationEvents> {
  private stateValue: PublicationState = 'sending';
  private totals = { epochs: 0, source_datagrams: 0, repair_datagrams: 0, wire_bytes: 0, sent_s: 0 };
  private lastReport: SenderReport | null = null;
  private runs = 0;
  private statsTimer: NodeJS.Timeout | null = null;
  private renewTimer: NodeJS.Timeout | null = null;
  private readonly startedAt = Date.now();
  private readonly supervisor: SenderSupervisor;
  readonly closed: Promise<void>;
  private resolveClosed!: () => void;

  constructor(
    private session: PublishResponse,
    private plan: SenderPlan,
    private readonly prepared: PreparedSource,
    binary: string,
    private readonly renew: () => Promise<PublishResponse>,
    private readonly opts: PublishOptions,
  ) {
    super();
    this.closed = new Promise((r) => (this.resolveClosed = r));
    this.supervisor = new SenderSupervisor({
      binary,
      args: () => senderArgs({ ...this.plan, durationS: this.runDuration() }),
      restartOnSuccess: opts.durationS === undefined,
      ...(opts.backoff ? { backoff: opts.backoff } : {}),
    });
    this.supervisor.on('spawn', () => {
      this.runs += 1;
      this.setState('sending');
    });
    this.supervisor.on('log', (l) => this.emit('log', l));
    this.supervisor.on('report', (r) => {
      this.lastReport = r;
      this.totals.epochs += r.epochs;
      this.totals.source_datagrams += r.source_datagrams;
      this.totals.repair_datagrams += r.repair_datagrams;
      this.totals.wire_bytes += r.wire_bytes;
      this.totals.sent_s += r.elapsed_ms / 1000;
      this.emit('report', r);
      this.emit('stats', this.stats());
    });
    this.supervisor.on('restart', () => this.setState('restarting'));
    this.supervisor.on('fatal', (e) => {
      this.reportError(e);
      void this.finish('failed');
    });
    this.supervisor.on('stopped', () => void this.finish('stopped'));
  }

  /** Where the sender sends now. */
  get target(): string {
    return `${this.plan.target.host}:${this.plan.target.port}`;
  }

  get state(): PublicationState {
    return this.stateValue;
  }

  /** Resolved active edge node names distributing this stream. */
  get distributionEdges(): string[] {
    return this.session.distribution_edges ?? [];
  }

  /** Resolved active regions distributing this stream. */
  get distributionRegions(): string[] {
    return this.session.distribution_regions ?? [];
  }

  get ingest(): IngestTarget[] {
    return this.session.ingest;
  }

  /** @internal */
  begin(): void {
    this.supervisor.start();
    this.statsTimer = setInterval(() => this.emit('stats', this.stats()), this.opts.statsIntervalMs ?? 5000);
    this.statsTimer.unref?.();
    this.scheduleRenew();
  }

  stats(): PublisherStats {
    const started = this.supervisor.startedAt;
    return {
      state: this.stateValue,
      stream: this.session.stream.name,
      codec: this.session.codec,
      target: this.target,
      runs: this.runs,
      restarts: this.supervisor.restarts,
      uptime_s: started ? Math.round((Date.now() - started) / 100) / 10 : 0,
      totals: { ...this.totals },
      last_report: this.lastReport,
    };
  }

  /** Stops the sender (it prints a final report) and removes temporary files. */
  async stop(): Promise<void> {
    await this.supervisor.stop();
    await this.closed;
  }

  private runDuration(): number {
    if (this.opts.durationS === undefined) return SEGMENT_S;
    const left = this.opts.durationS - Math.floor((Date.now() - this.startedAt) / 1000);
    return Math.max(1, left);
  }

  private scheduleRenew(): void {
    const expires = Date.parse(this.session.expires_at);
    if (!Number.isFinite(expires)) return;
    this.renewTimer = setTimeout(() => void this.doRenew(), renewDelayMs(expires, Date.now()));
    this.renewTimer.unref?.();
  }

  private async doRenew(): Promise<void> {
    if (this.stateValue === 'stopped' || this.stateValue === 'failed') return;
    try {
      const next = await this.renew();
      this.session = next;
      const plan = buildSenderPlan(next, this.opts, this.prepared.source, this.plan.durationS);
      const moved = plan.target.host !== this.plan.target.host || plan.target.port !== this.plan.target.port;
      this.plan = plan;
      if (moved) {
        this.emit('log', `wavey: ingest moved to ${this.target}; restarting the sender`);
        await this.supervisor.restartNow();
      }
      this.scheduleRenew();
    } catch (e) {
      this.reportError(e as Error);
      this.renewTimer = setTimeout(() => void this.doRenew(), 10_000);
      this.renewTimer.unref?.();
    }
  }

  /**
   * 'error' with no listener would throw from inside a timer or child-process
   * callback and end the caller's process; without a listener it goes to 'log'.
   */
  private reportError(e: Error): void {
    if (this.listenerCount('error') > 0) this.emit('error', e);
    else this.emit('log', `wavey: ${e.message}`);
  }

  private setState(s: PublicationState): void {
    if (s === this.stateValue) return;
    this.stateValue = s;
    this.emit('state', s);
  }

  private async finish(s: 'stopped' | 'failed'): Promise<void> {
    if (this.statsTimer) clearInterval(this.statsTimer);
    if (this.renewTimer) clearTimeout(this.renewTimer);
    this.statsTimer = this.renewTimer = null;
    if (this.stateValue === 'stopped' || this.stateValue === 'failed') return;
    this.setState(s);
    this.emit('stats', this.stats());
    await this.prepared.cleanup().catch(() => {});
    this.resolveClosed();
  }
}

/**
 * Publishes a stream. `url` is the Wavey API URL (WAVEY_URL), `token` an
 * access token with a publish grant. Resolves once the sender has been
 * started; listen on the returned Publication for 'stats', 'state', 'log'
 * and 'error', and call stop() to end.
 */
export async function publish(url: string, token: string, options: PublishOptions): Promise<Publication> {
  const binary = await resolveSender(options.sender);
  const body: PublishRequest = {
    client: { sdk: '@wavey/publisher', version: VERSION, platform: `node ${process.version} ${process.platform}` },
    ...(options.stream !== undefined ? { stream: options.stream } : {}),
    ...(options.codec !== undefined ? { codec: options.codec } : {}),
    ...(options.sourceIp !== undefined ? { source_ip: options.sourceIp } : {}),
    ...(options.edges !== undefined ? { edges: options.edges } : {}),
    ...(options.regions !== undefined ? { regions: options.regions } : {}),
  };
  const call = () =>
    requestPublish(url, token, body, {
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.readyTimeoutMs !== undefined ? { readyTimeoutMs: options.readyTimeoutMs } : {}),
    });
  const session = await call();
  const prepared = await prepareSource({
    source: options.source,
    channels: session.stream.channels,
    ...(options.path !== undefined ? { path: options.path } : {}),
    ...(options.synthetic !== undefined ? { synthetic: options.synthetic } : {}),
    ...(options.workDir !== undefined ? { workDir: options.workDir } : {}),
    ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
  });
  let plan: SenderPlan;
  try {
    plan = buildSenderPlan(session, options, prepared.source, SEGMENT_S);
    senderArgs(plan); // validate before starting
  } catch (e) {
    await prepared.cleanup();
    throw e;
  }
  const publication = new Publication(session, plan, prepared, binary, call, options);
  publication.begin();
  return publication;
}
