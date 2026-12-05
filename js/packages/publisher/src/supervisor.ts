// Runs the native sender, restarts it when it exits (exponential backoff,
// reset after a run that lasted long enough), and turns its output into
// events: each end-of-run report, and stderr lines as logs.

import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createInterface } from 'node:readline';
import { parseSenderReport, type SenderReport } from './report';

export interface BackoffOptions {
  /** First restart delay, ms (default 500). */
  initialMs?: number;
  /** Cap, ms (default 30 000). */
  maxMs?: number;
  /** A run at least this long resets the delay, ms (default 30 000). */
  resetAfterMs?: number;
  /** Give up after this many restarts in a row without a long run (default Infinity). */
  maxRestarts?: number;
}

export interface SenderExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  ranMs: number;
  report: SenderReport | null;
}

export interface SupervisorEvents {
  spawn: [pid: number | undefined, args: string[]];
  exit: [SenderExit];
  report: [SenderReport];
  log: [line: string];
  restart: [delayMs: number, attempt: number];
  /** Gave up (maxRestarts) or could not start the binary. */
  fatal: [Error];
  stopped: [];
}

export interface SupervisorOptions {
  binary: string;
  /** Called before every start, so a restart may use new arguments (e.g. a new ingest target). */
  args: () => string[];
  backoff?: BackoffOptions;
  /** Restart after a clean exit too (the sender ends after --duration-seconds). Default true. */
  restartOnSuccess?: boolean;
  env?: NodeJS.ProcessEnv;
  /** Grace period after SIGTERM before SIGKILL, ms (default 5000). */
  killAfterMs?: number;
}

export function backoffDelay(attempt: number, o: BackoffOptions = {}): number {
  const initial = o.initialMs ?? 500;
  const max = o.maxMs ?? 30_000;
  return Math.min(max, initial * 2 ** Math.max(0, attempt - 1));
}

export class SenderSupervisor extends EventEmitter<SupervisorEvents> {
  private child: ChildProcess | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stopping = false;
  /** Set by restartNow: the next exit restarts at once, whatever its code. */
  private restartRequested = false;
  private attempt = 0;
  restarts = 0;
  startedAt: number | null = null;

  constructor(private readonly opts: SupervisorOptions) {
    super();
  }

  get running(): boolean {
    return this.child !== null;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  start(): void {
    if (this.child || this.timer || this.stopping) return;
    this.launch();
  }

  /** Asks the sender to stop (SIGTERM, then SIGKILL after the grace period); resolves when it has exited. */
  stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const child = this.child;
    if (!child) {
      this.emit('stopped');
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const kill = setTimeout(() => child.kill('SIGKILL'), this.opts.killAfterMs ?? 5000);
      child.once('close', () => {
        clearTimeout(kill);
        resolve();
      });
      child.kill('SIGTERM');
    });
  }

  /** Restarts now with fresh arguments (e.g. after the ingest target changed). */
  async restartNow(): Promise<void> {
    if (this.stopping) return;
    const child = this.child;
    if (!child) return;
    await new Promise<void>((resolve) => {
      child.once('close', () => resolve());
      this.attempt = 0;
      this.restartRequested = true;
      child.kill('SIGTERM');
    });
  }

  private launch(): void {
    let args: string[];
    try {
      args = this.opts.args();
    } catch (e) {
      this.emit('fatal', e as Error);
      return;
    }
    const started = Date.now();
    this.startedAt = started;
    let stdout = '';
    let spawnError: Error | null = null;
    const child = spawn(this.opts.binary, args, { stdio: ['ignore', 'pipe', 'pipe'], env: this.opts.env ?? process.env });
    this.child = child;
    child.on('error', (e) => {
      spawnError = e;
    });
    child.on('spawn', () => this.emit('spawn', child.pid, args));
    child.stdout?.setEncoding('utf8').on('data', (d: string) => {
      if (stdout.length < 1_000_000) stdout += d;
    });
    if (child.stderr) createInterface({ input: child.stderr }).on('line', (line) => this.emit('log', line));
    child.on('close', (code, signal) => {
      this.child = null;
      this.startedAt = null;
      const ranMs = Date.now() - started;
      if (spawnError && (spawnError as NodeJS.ErrnoException).code === 'ENOENT') {
        this.emit('fatal', new Error(`sender binary not found: ${this.opts.binary} (set WAVEY_AEP1_SENDER or the sender option)`));
        return;
      }
      const report = parseSenderReport(stdout);
      if (report) this.emit('report', report);
      this.emit('exit', { code, signal, ranMs, report });
      if (this.stopping) {
        this.emit('stopped');
        return;
      }
      if (this.restartRequested) {
        // restartNow: start again with fresh arguments, even when the run ended cleanly
        // (a sender stopped by SIGTERM exits 0 after its report).
        this.restartRequested = false;
        this.attempt = 0;
        this.restarts += 1;
        this.emit('restart', 0, 0);
        this.timer = setTimeout(() => {
          this.timer = null;
          if (!this.stopping) this.launch();
        }, 0);
        return;
      }
      if (code === 0 && this.opts.restartOnSuccess === false) {
        this.stopping = true;
        this.emit('stopped');
        return;
      }
      if (ranMs >= (this.opts.backoff?.resetAfterMs ?? 30_000)) this.attempt = 0;
      this.attempt += 1;
      if (this.attempt > (this.opts.backoff?.maxRestarts ?? Infinity)) {
        this.emit('fatal', new Error(`sender exited ${this.attempt - 1} times in a row (last: code ${code}, signal ${signal})`));
        return;
      }
      const delay = code === 0 ? 0 : backoffDelay(this.attempt, this.opts.backoff);
      this.restarts += 1;
      this.emit('restart', delay, this.attempt);
      this.timer = setTimeout(() => {
        this.timer = null;
        if (!this.stopping) this.launch();
      }, delay);
    });
  }
}
