// Stats beacons to /v1/listen/stats every stats_interval_s. The regular
// beacon uses fetch with keepalive so the answer can carry a move; the last
// one (stop(), page hide) uses navigator.sendBeacon, which survives unload.
// Both send JSON; sendBeacon's body is typed text/plain so it needs no CORS
// preflight. The API parses the body as JSON whatever its Content-Type.

import { LIMITS, type ListenStatsRequest, type ListenStatsResponse, type ListenerStats } from '@wavey/protocol';

export interface BeaconOptions {
  url: string;
  sessionId: string;
  statsKey: string;
  fetch: typeof fetch;
  sendBeacon?: (url: string, data: BodyInit) => boolean;
  onMove: (move: NonNullable<ListenStatsResponse['move']>) => void;
  onSent?: (count: number) => void;
}

export class StatsBeacon {
  private readonly o: BeaconOptions;
  private queue: ListenerStats[] = [];
  private inFlight = false;
  private ended = false;
  sent = 0;
  failed = 0;
  /** Samples dropped because the API refused them (4xx): resending cannot help. */
  dropped = 0;

  constructor(options: BeaconOptions) {
    this.o = options;
  }

  add(sample: ListenerStats): void {
    this.queue.push(sample);
    const max = LIMITS.maxListenerStatsPerPost;
    if (this.queue.length > max) this.queue.splice(0, this.queue.length - max);
  }

  body(samples: ListenerStats[], ended: boolean): ListenStatsRequest {
    return {
      session_id: this.o.sessionId,
      stats_key: this.o.statsKey,
      samples,
      ...(ended ? { ended: true } : {}),
    };
  }

  /** Send queued samples now (fetch keepalive). */
  async flush(): Promise<void> {
    if (this.ended || this.inFlight || this.queue.length === 0) return;
    const samples = this.queue;
    this.queue = [];
    this.inFlight = true;
    try {
      const response = await this.o.fetch(this.o.url, {
        method: 'POST',
        keepalive: true,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(this.body(samples, false)),
      });
      if (!response.ok) {
        if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
          // Refused (bad sample, unknown session or key): the same samples would be refused again.
          this.failed += 1;
          this.dropped += samples.length;
          return;
        }
        throw new Error(`stats beacon: HTTP ${response.status}`);
      }
      this.sent += 1;
      this.o.onSent?.(samples.length);
      const answer = (await response.json().catch(() => undefined)) as ListenStatsResponse | undefined;
      if (answer?.move && Array.isArray(answer.move.edges)) this.o.onMove(answer.move);
    } catch {
      this.failed += 1;
      // Keep the samples for the next beacon (bounded by add()).
      this.queue = samples.concat(this.queue).slice(-LIMITS.maxListenerStatsPerPost);
    } finally {
      this.inFlight = false;
    }
  }

  /** The last beacon: sendBeacon if available, else fetch keepalive. */
  final(last: ListenerStats | undefined): boolean {
    // Once: stop() after a page hide (or the reverse) sends nothing more.
    if (this.ended) return false;
    this.ended = true;
    if (last) this.add(last);
    const body = JSON.stringify(this.body(this.queue, true));
    this.queue = [];
    const send = this.o.sendBeacon;
    if (send) {
      try {
        if (send(this.o.url, new Blob([body], { type: 'text/plain;charset=UTF-8' }))) {
          this.sent += 1;
          return true;
        }
      } catch {
        // fall through to fetch
      }
    }
    void this.o
      .fetch(this.o.url, { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body })
      .catch(() => undefined);
    this.sent += 1;
    return true;
  }
}
