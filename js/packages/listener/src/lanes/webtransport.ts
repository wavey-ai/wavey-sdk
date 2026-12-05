// The WebTransport lane: AEP1 datagrams from the edge, as the native UDP
// lane gets them, after the subscription datagram
// "WAVEY-AUDIO-EPOCH/2 <aep1 session>" (or /1, unscoped, when the API gave
// no session id). Datagrams are unreliable, so the subscription is resent
// until the first audio datagram arrives (the edge reads only the first).
//
// Loss: without a RaptorQ decoder (opts.fec) repair datagrams are dropped
// and a lost source datagram loses its epoch; see Aep1Receiver.

import { base64Decode } from '@wavey/protocol';
import { errorMessage } from '../errors';
import { subscriptionMessage } from '../aep1/datagram';
import { Aep1Receiver, groupUnits, type FecReceiver, type ReceiverCounters } from '../aep1/receiver';
import type { AudioUnit } from '../media/unit';
import type { LaneSink, MediaLane } from './lane';

export interface WebTransportLaneOptions {
  url: string;
  certHashes?: string[];
  aep1SessionId?: string;
  edgeTicket?: string;
  groupId?: number;
  fec?: FecReceiver;
  sink: LaneSink;
  WebTransport?: typeof WebTransport;
  /** Fail if the session is not ready by then (ms). */
  connectTimeoutMs?: number;
  /** Fail when no datagram arrives for this long (ms). */
  idleFailMs?: number;
  now?: () => number;
}

export class WebTransportLane implements MediaLane {
  readonly kind = 'webtransport' as const;
  private readonly o: WebTransportLaneOptions;
  private readonly receiver: Aep1Receiver;
  private readonly now: () => number;
  private wt: WebTransport | undefined;
  private stopped = false;
  private gotMedia = false;
  private lastGroupAt: number | undefined;
  private lastDatagramAt = 0;
  private timers: ReturnType<typeof setInterval>[] = [];

  constructor(options: WebTransportLaneOptions) {
    this.o = options;
    this.now = options.now ?? (() => performance.now());
    this.receiver = new Aep1Receiver({
      ...(options.aep1SessionId !== undefined ? { sessionId: options.aep1SessionId } : {}),
      ...(options.groupId !== undefined ? { groupId: options.groupId } : {}),
      ...(options.fec ? { fec: options.fec } : {}),
    });
  }

  get counters(): ReceiverCounters {
    return this.receiver.counters;
  }

  async start(): Promise<void> {
    const WT = this.o.WebTransport ?? (globalThis as { WebTransport?: typeof WebTransport }).WebTransport;
    if (!WT) throw new Error('WebTransport is not available in this browser');
    const options: WebTransportOptions = {};
    if (this.o.certHashes?.length) {
      options.serverCertificateHashes = this.o.certHashes.map((h) => ({ algorithm: 'sha-256', value: base64Decode(h) as BufferSource }));
    }
    const wt = new WT(this.o.url, options);
    this.wt = wt;
    // If start() gives up (timeout), `closed` rejects with nobody listening yet.
    wt.closed.catch(() => undefined);
    const timeout = this.o.connectTimeoutMs ?? 5000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        wt.ready,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`WebTransport to ${new URL(this.o.url).host} not ready after ${timeout} ms`)), timeout);
        }),
      ]);
    } catch (error) {
      this.stop();
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (this.stopped) throw new Error('stopped while connecting');
    void wt.closed
      .then(() => this.fail('the edge closed the WebTransport session'))
      .catch((error: unknown) => this.fail(`WebTransport session failed: ${errorMessage(error)}`));
    await this.subscribe();
    this.lastDatagramAt = this.now();
    this.timers.push(
      setInterval(() => {
        if (!this.gotMedia) void this.subscribe();
      }, 500),
      setInterval(() => {
        const idle = this.now() - this.lastDatagramAt;
        if (idle > (this.o.idleFailMs ?? 3000)) this.fail(`no audio datagrams for ${Math.round(idle)} ms`);
      }, 500),
    );
    void this.read(wt);
  }

  private async subscribe(): Promise<void> {
    const wt = this.wt;
    if (!wt || this.stopped) return;
    const writer = wt.datagrams.writable.getWriter();
    try {
      await writer.write(subscriptionMessage(this.o.aep1SessionId, this.o.edgeTicket));
    } catch {
      // A failed write is retried by the timer; a dead session fails via closed.
    } finally {
      writer.releaseLock();
    }
  }

  private async read(wt: WebTransport): Promise<void> {
    const reader = wt.datagrams.readable.getReader();
    try {
      while (!this.stopped) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value) continue;
        this.lastDatagramAt = this.now();
        const groups = this.receiver.push(value as Uint8Array);
        if (groups.length === 0) continue;
        this.gotMedia = true;
        const units: AudioUnit[] = [];
        let bytes = 0;
        for (const group of groups) {
          bytes += group.payload.length;
          try {
            units.push(...groupUnits(group));
          } catch (error) {
            this.o.sink.failure({ kind: 'media', message: errorMessage(error), recoverable: true });
          }
        }
        const t = this.now();
        if (this.lastGroupAt !== undefined) this.o.sink.arrival(t - this.lastGroupAt);
        this.lastGroupAt = t;
        this.o.sink.units(units, { bytes, parts: groups.length });
      }
    } catch (error) {
      this.fail(`reading datagrams failed: ${errorMessage(error)}`);
    } finally {
      reader.releaseLock();
    }
  }

  private fail(message: string): void {
    if (this.stopped) return;
    this.stop();
    this.o.sink.failure({ kind: 'unavailable', message, recoverable: false });
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    try {
      this.wt?.close();
    } catch {
      // already closed
    }
  }
}
