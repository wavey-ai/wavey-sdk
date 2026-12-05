// The LL-HLS lane. Two ways to read a Needletail edge:
//
// - tail (default on Needletail edges): GET /live/<stream>/tail?after=N&parts=K
//   blocks until K consecutive parts after N exist and returns their bytes
//   back to back. One request per K parts instead of one per part, which is
//   what makes 1 ms parts playable from a browser.
// - parts (any LL-HLS server): blocking playlist reloads (_HLS_msn/_HLS_part),
//   the PRELOAD-HINT part requested ahead, each new part fetched.
//
// Every request carries the Wavey session as CMCD sid so the edge's
// admission and drain see one reader. A drain shows up as a redirected
// playlist or tail request (307 to another edge of the region); the lane keeps
// reading through the redirect and tells the listener, which moves edge.

import { isAbortError, errorMessage } from '../errors';
import { blockingReloadUrl, isMultivariant, parseMediaPlaylist, parseMultivariant, pickVariant, type MediaPlaylist, type PlaylistPart } from '../hls/playlist';
import { fragmentUnits, parseInit, readBoxes, type Mp4Init } from '../media/mp4';
import { opaqueUnits, type OpaqueHints } from '../media/opaque';
import type { AudioUnit } from '../media/unit';
import { alternatesFrom, type LaneFailure, type LaneSink, type MediaLane } from './lane';
import { toBytes } from '../bytes';
import { MAX_TAIL_PARTS, placeTailBatch, tailHeaders, tailUrl } from '../hls/tail';

export interface HlsLaneOptions {
  url: string;
  sessionId: string;
  hints: OpaqueHints;
  fetch: typeof fetch;
  sink: LaneSink;
  /** Start this far behind the newest part (ms). */
  startBehindMs: number;
  /** Tail batch length (ms of audio per request). */
  batchMs: number;
  mode: 'auto' | 'tail' | 'parts';
  /** No new media for this long: the lane fails so the listener moves edge. */
  stallFailMs?: number;
  /**
   * start() fails when the edge has not answered the playlist (and init) by
   * then, ms (default 8000). A hung connection must not hold the listener.
   */
  startTimeoutMs?: number;
  now?: () => number;
  /**
   * The playlist request already sent (by listener.play(), while the audio
   * context starts): the first playlist load uses it instead of a new request.
   */
  playlistPrefetch?: Promise<Response>;
  /**
   * When the extrapolated edge head runs this far ahead of what was read, ms
   * (default 500), the playlist is reloaded (at most every max(250, this) ms)
   * to learn how far behind the lane really is.
   */
  behindProbeMs?: number;
}

class LaneError extends Error {
  readonly failure: LaneFailure;
  constructor(failure: LaneFailure) {
    super(failure.message);
    this.failure = failure;
  }
}

export class HlsLane implements MediaLane {
  readonly kind = 'hls' as const;
  private readonly o: HlsLaneOptions;
  private readonly abort = new AbortController();
  private readonly now: () => number;
  private playlistUrl: string;
  private playlist: MediaPlaylist | undefined;
  private init: Mp4Init | undefined;
  private stopped = false;
  private drainReported = false;
  private lastDeliveryAt: number | undefined;
  private lastProgressAt = 0;
  private readonly prefetch = new Map<number, Promise<Response>>();
  private watchdog: ReturnType<typeof setInterval> | undefined;
  /** The mode in use after start(). */
  mode: 'tail' | 'parts' = 'tail';
  /** Newest part a playlist listed, and when it was read (local clock). */
  private head: { seq: number; at: number } | undefined;
  private resyncWanted = false;
  /** The next delivered unit starts after a jump (the sequencer restarts). */
  private discontinuity = false;
  private anchoredAt = 0;
  /** Resyncs performed, and parts they skipped. */
  readonly resyncs = { count: 0, skippedParts: 0 };

  constructor(options: HlsLaneOptions) {
    this.o = options;
    this.now = options.now ?? (() => performance.now());
    this.playlistUrl = options.url;
  }

  async start(): Promise<void> {
    const startTimeout = this.o.startTimeoutMs ?? 8000;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      this.abort.abort();
    }, startTimeout);
    try {
      let pl = await this.loadPlaylist(this.playlistUrl);
      if (pl.mediaKind === 'ts') throw new LaneError({ kind: 'media', message: 'MPEG-TS audio parts are not supported by this listener', recoverable: false });
      if (pl.mapUri) {
        const res = await this.get(new URL(pl.mapUri, this.playlistUrl).toString());
        this.init = parseInit(toBytes(await res.arrayBuffer()));
        this.o.sink.init?.(this.init);
      }
      if (pl.parts.length === 0 && !pl.preloadHint) {
        pl = await this.reload(pl);
      }
      this.setPlaylist(pl);
      const hasSequences = pl.parts.some((p) => p.sequence !== undefined) || pl.preloadHint?.sequence !== undefined;
      this.mode = this.o.mode === 'parts' || !hasSequences ? 'parts' : 'tail';
      this.lastProgressAt = this.now();
      this.startWatchdog();
      void this.run();
    } catch (error) {
      this.stop();
      if (timedOut) {
        throw new LaneError({ kind: 'network', message: `the edge did not answer within ${startTimeout} ms`, recoverable: false });
      }
      throw error instanceof LaneError ? error : new LaneError({ kind: 'network', message: errorMessage(error), recoverable: false });
    } finally {
      clearTimeout(timer);
    }
  }

  /** Jump to the live edge before the next request (see MediaLane.resync). */
  resync(): void {
    if (!this.stopped) this.resyncWanted = true;
  }

  private setPlaylist(pl: MediaPlaylist): void {
    this.playlist = pl;
    const newest = pl.parts.filter((p) => p.sequence !== undefined).at(-1)?.sequence;
    if (newest !== undefined && (this.head === undefined || newest >= this.head.seq)) this.head = { seq: newest, at: this.now() };
    this.anchoredAt = this.now();
  }

  /** Parts the edge is known to hold past `after` (from the newest playlist). */
  private behindParts(after: number): number {
    return this.head ? Math.max(0, this.head.seq - after) : 0;
  }

  /**
   * Reload the playlist in the background: every 10 s (to re-date the
   * tail), and more often while the head extrapolated from the last one
   * runs well ahead of the reader (it may be falling behind).
   */
  private maybeRefresh(after: number): void {
    const now = this.now();
    const sinceAnchor = now - this.anchoredAt;
    const probe = this.o.behindProbeMs ?? 500;
    let due = sinceAnchor > 10_000;
    if (!due && sinceAnchor > Math.max(250, probe) && this.head) {
      const partMs = this.partSeconds() * 1000;
      const extrapolated = this.head.seq + (now - this.head.at) / partMs;
      due = (extrapolated - after) * partMs > probe;
    }
    if (!due) return;
    this.anchoredAt = now;
    void this.get(this.playlistUrl)
      .then((r) => r.text())
      .then((text) => {
        if (!this.stopped) this.setPlaylist(parseMediaPlaylist(text));
      })
      .catch(() => undefined);
  }

  /** resync(): a fresh playlist, then read from startBehindMs behind its newest part. */
  private async jumpToLive(after: number): Promise<number> {
    this.resyncWanted = false;
    const pl = parseMediaPlaylist(await (await this.get(this.playlistUrl)).text());
    this.setPlaylist(pl);
    const target = this.startSequence(pl) - 1;
    const skipped = Math.max(0, target - after);
    this.resyncs.count += 1;
    this.resyncs.skippedParts += skipped;
    if (skipped > 0) this.discontinuity = true;
    this.o.sink.resynced?.({ parts: skipped, ms: skipped * this.partSeconds() * 1000 });
    return Math.max(after, target);
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.watchdog !== undefined) clearInterval(this.watchdog);
    this.watchdog = undefined;
    this.abort.abort();
    this.prefetch.clear();
  }

  /**
   * Requests have no timeout of their own (blocking reloads and tail reads
   * wait on purpose), so a hung connection to a dead edge would never fail.
   * The watchdog fails the lane when nothing was delivered for a while.
   */
  private startWatchdog(): void {
    const limit = (this.o.stallFailMs ?? 4000) + 2000;
    const every = Math.max(50, Math.min(500, limit / 4));
    this.watchdog = setInterval(() => {
      if (this.stopped) return;
      const stalled = this.now() - this.lastProgressAt;
      if (stalled <= limit) return;
      this.stop();
      this.o.sink.failure({ kind: 'unavailable', message: `no media from the edge for ${Math.round(stalled)} ms (request hung)`, recoverable: false });
    }, every);
  }

  // ---- HTTP ----

  private withSession(url: string): string {
    const u = new URL(url);
    if (!u.searchParams.has('CMCD')) u.searchParams.set('CMCD', `sid="${this.o.sessionId}"`);
    return u.toString();
  }

  private async get(url: string, init: RequestInit = {}): Promise<Response> {
    const res = await this.raw(url, init);
    if (!res.ok) throw new LaneError(failureFor(res, url));
    return res;
  }

  private async raw(url: string, init: RequestInit = {}): Promise<Response> {
    if (this.stopped) throw new DOMException('the lane stopped', 'AbortError');
    const res = await this.o.fetch(this.withSession(url), { cache: 'no-store', signal: this.abort.signal, ...init });
    if (res.redirected && !this.drainReported) {
      this.drainReported = true;
      this.o.sink.failure({
        kind: 'drain',
        message: `the edge redirected ${new URL(url).pathname} to ${new URL(res.url).host} (draining)`,
        alternates: [res.url],
        recoverable: true,
      });
    }
    return res;
  }

  private async loadPlaylist(url: string): Promise<MediaPlaylist> {
    const prefetched = this.o.playlistPrefetch;
    this.o.playlistPrefetch = undefined;
    let res: Response | undefined = prefetched ? await prefetched.catch(() => undefined) : undefined;
    if (res && !res.ok) res = undefined;
    if (res?.redirected) res = undefined; // let the normal path see (and report) the drain
    if (this.stopped) throw new DOMException('the lane stopped', 'AbortError');
    if (!res) res = await this.get(url);
    const text = await res.text();
    if (isMultivariant(text)) {
      const variant = pickVariant(parseMultivariant(text), res.url || url);
      if (!variant) throw new LaneError({ kind: 'media', message: 'the multivariant playlist lists no variants', recoverable: false });
      this.playlistUrl = new URL(variant.uri, res.url || url).toString();
      return this.loadPlaylist(this.playlistUrl);
    }
    return parseMediaPlaylist(text);
  }

  private async reload(previous: MediaPlaylist): Promise<MediaPlaylist> {
    if (previous.canBlockReload) {
      return parseMediaPlaylist(await (await this.get(blockingReloadUrl(this.playlistUrl, previous.next))).text());
    }
    await sleep(Math.max(1, (previous.partTarget ?? 0.1) * 1000), this.abort.signal);
    return parseMediaPlaylist(await (await this.get(this.playlistUrl)).text());
  }

  // ---- reading ----

  private async run(): Promise<void> {
    try {
      if (this.mode === 'tail') {
        const fellBack = await this.runTail();
        if (fellBack && !this.stopped) {
          this.mode = 'parts';
          await this.runParts();
        }
      } else {
        await this.runParts();
      }
    } catch (error) {
      if (this.stopped || isAbortError(error)) return;
      this.o.sink.failure(error instanceof LaneError ? error.failure : { kind: 'network', message: errorMessage(error), recoverable: false });
    }
  }

  private partSeconds(): number {
    const pl = this.playlist;
    return pl?.parts.at(-1)?.duration || pl?.partTarget || 0.001;
  }

  private partSamples(): number {
    return Math.max(1, Math.round(this.partSeconds() * this.o.hints.sampleRate));
  }

  /** The first sequence to read: startBehindMs behind the newest part. */
  private startSequence(pl: MediaPlaylist): number {
    const listed = pl.parts.filter((p) => p.sequence !== undefined && !p.gap);
    const newest = listed.at(-1)?.sequence ?? (pl.preloadHint?.sequence !== undefined ? pl.preloadHint.sequence - 1 : 0);
    const oldest = listed[0]?.sequence ?? newest;
    const back = Math.max(1, Math.ceil(this.o.startBehindMs / (this.partSeconds() * 1000)));
    return Math.max(oldest, newest - back + 1);
  }

  private deliver(units: AudioUnit[], bytes: number, parts: number, last?: number): void {
    const t = this.now();
    if (this.lastDeliveryAt !== undefined) this.o.sink.arrival(t - this.lastDeliveryAt);
    this.lastDeliveryAt = t;
    this.lastProgressAt = t;
    if (this.discontinuity && units.length > 0) {
      this.discontinuity = false;
      units = [{ ...(units[0] as AudioUnit), discontinuity: true }, ...units.slice(1)];
    }
    const behindMs = last !== undefined && this.head ? this.behindParts(last) * this.partSeconds() * 1000 : undefined;
    this.o.sink.units(units, { bytes, parts, ...(behindMs !== undefined ? { behindMs } : {}) });
  }

  private unitsOf(bytes: Uint8Array, firstSequence: number | undefined): AudioUnit[] {
    if (this.init) return fragmentUnits(bytes, this.init);
    const pts = firstSequence !== undefined ? firstSequence * this.partSamples() : undefined;
    return opaqueUnits(bytes, this.o.hints, pts);
  }

  /** Returns true when the edge has no tail route and the parts mode should take over. */
  private async runTail(): Promise<boolean> {
    const pl = this.playlist as MediaPlaylist;
    let after = this.startSequence(pl) - 1;
    const k = Math.min(MAX_TAIL_PARTS, Math.max(1, Math.round(this.o.batchMs / (this.partSeconds() * 1000))));
    // The first request takes the whole start backlog at once (the parts exist,
    // so the edge answers at once) instead of K at a time, one round trip each.
    /** Largest K the edge accepted so far: a 400 for a catch-up K lowers it (K above its retained window). */
    let cap = MAX_TAIL_PARTS;
    let nextK = Math.min(cap, Math.max(k, catchUpParts(pl, after)));
    const stallFail = this.o.stallFailMs ?? 4000;
    this.anchoredAt = this.now();
    while (!this.stopped) {
      if (this.resyncWanted) {
        after = await this.jumpToLive(after);
        nextK = Math.min(cap, Math.max(k, this.behindParts(after)));
      }
      this.maybeRefresh(after);
      const url = tailUrl(this.playlistUrl, after, nextK);
      const res = await this.raw(url);
      if (res.status === 400 && nextK > k) {
        // A catch-up K above the edge's retained window is refused (400): ask for the base K, do not fall back to parts.
        cap = Math.max(k, Math.floor(nextK / 2));
        nextK = cap;
        continue;
      }
      if (res.status === 404 || res.status === 405 || (res.status === 400 && this.o.mode === 'auto')) {
        if (this.o.mode === 'tail') throw new LaneError(failureFor(res, url));
        return true;
      }
      if (res.status === 204) {
        const stalled = this.now() - this.lastProgressAt;
        if (stalled > stallFail) {
          throw new LaneError({ kind: 'unavailable', message: `no media from the edge for ${Math.round(stalled)} ms`, recoverable: false });
        }
        if (stalled > Math.max(300, this.o.batchMs * 4)) after = await this.skipHole(after);
        continue;
      }
      if (!res.ok) throw new LaneError(failureFor(res, url));
      const bytes = toBytes(await res.arrayBuffer());
      // Needletail edges expose only x-sequence (the batch's last part) to
      // cross-origin pages; start/end need Access-Control-Expose-Headers.
      const seq = tailHeaders((name) => res.headers.get(name));
      let units: AudioUnit[];
      let batch;
      try {
        units = this.unitsOf(bytes, seq.start ?? after + 1);
        // Opaque parts are one unit each: a batch shorter than end - after started past a hole the edge skipped.
        batch = placeTailBatch({
          after,
          requested: nextK,
          ...seq,
          units: this.init ? Math.max(1, readBoxes(bytes).filter((b) => b.type === 'moof').length) : units.length,
        });
        if (batch.derivedStart && !this.init) units = this.unitsOf(bytes, batch.first);
      } catch (error) {
        throw new LaneError({ kind: 'media', message: `tail batch after ${after}: ${errorMessage(error)}`, recoverable: false });
      }
      if (batch.skipped > 0 && (seq.start !== undefined || batch.derivedStart)) this.o.sink.lost(batch.skipped);
      units = stampProgramTime(units, this.programTimeOf(batch.first));
      after = batch.last;
      // Behind the edge (a slow link, a stall, the start): ask for what is known to exist, up to the cap.
      nextK = Math.min(cap, Math.max(k, this.behindParts(after)));
      this.deliver(units, bytes.length, batch.count, after);
    }
    return false;
  }

  /**
   * PROGRAM-DATE-TIME of a part sequence, extrapolated from the newest part
   * the last playlist dated (parts are contiguous in time).
   */
  private programTimeOf(sequence: number): number | undefined {
    const anchor = this.playlist?.parts.filter((p) => p.sequence !== undefined && p.programTimeMs !== undefined).at(-1);
    if (!anchor || anchor.sequence === undefined || anchor.programTimeMs === undefined) return undefined;
    return anchor.programTimeMs + (sequence - anchor.sequence) * this.partSeconds() * 1000;
  }

  /** A hole the edge cannot fill: skip to the next part the playlist lists. */
  private async skipHole(after: number): Promise<number> {
    const pl = parseMediaPlaylist(await (await this.get(this.playlistUrl)).text());
    this.setPlaylist(pl);
    const nextGood = pl.parts.find((p) => p.sequence !== undefined && p.sequence > after && !p.gap);
    if (!nextGood || nextGood.sequence === undefined || nextGood.sequence === after + 1) return after;
    this.o.sink.lost(nextGood.sequence - after - 1);
    this.lastProgressAt = this.now();
    return nextGood.sequence - 1;
  }

  private async runParts(): Promise<void> {
    let pl = this.playlist as MediaPlaylist;
    const startSeq = this.startSequence(pl);
    let cursor: { seq?: number; key: string } | undefined;
    const keyOf = (p: PlaylistPart) => `${p.msn}:${p.partIndex}`;
    // Parts before the start point count as already read.
    const startPart = pl.parts.find((p) => p.sequence === undefined || p.sequence >= startSeq);
    const idx = startPart ? pl.parts.indexOf(startPart) : pl.parts.length;
    const before = pl.parts[idx - 1];
    if (before) cursor = { ...(before.sequence !== undefined ? { seq: before.sequence } : {}), key: keyOf(before) };
    const stallFail = this.o.stallFailMs ?? 4000;

    while (!this.stopped) {
      if (this.resyncWanted) {
        if (cursor?.seq !== undefined) {
          cursor = { seq: await this.jumpToLive(cursor.seq), key: '' };
          pl = this.playlist as MediaPlaylist;
        } else this.resyncWanted = false; // parts without sequences: nothing to jump by
      }
      const fresh = newParts(pl.parts, cursor);
      this.preload(pl);
      const fetched = fresh.map((part) => (part.gap ? Promise.resolve(undefined) : this.fetchPart(part)));
      for (let i = 0; i < fresh.length; i += 1) {
        const part = fresh[i] as PlaylistPart;
        const bytes = await fetched[i];
        cursor = { ...(part.sequence !== undefined ? { seq: part.sequence } : {}), key: keyOf(part) };
        if (!bytes) {
          this.o.sink.lost(1);
          continue;
        }
        let units: AudioUnit[];
        try {
          units = this.unitsOf(bytes, part.sequence);
        } catch (error) {
          throw new LaneError({ kind: 'media', message: `${part.uri}: ${errorMessage(error)}`, recoverable: false });
        }
        units = stampProgramTime(units, part.programTimeMs);
        this.deliver(units, bytes.length, 1, part.sequence);
      }
      if (this.now() - this.lastProgressAt > stallFail) {
        throw new LaneError({ kind: 'unavailable', message: 'the playlist stopped advancing', recoverable: false });
      }
      pl = await this.reload(pl);
      this.setPlaylist(pl);
    }
  }

  private preload(pl: MediaPlaylist): void {
    const hint = pl.preloadHint;
    if (!hint || hint.sequence === undefined || this.prefetch.has(hint.sequence)) return;
    const promise = this.raw(new URL(hint.uri, this.playlistUrl).toString());
    promise.catch(() => undefined);
    this.prefetch.set(hint.sequence, promise);
    if (this.prefetch.size > 8) {
      const oldest = this.prefetch.keys().next().value;
      if (oldest !== undefined) this.prefetch.delete(oldest);
    }
  }

  private async fetchPart(part: PlaylistPart): Promise<Uint8Array | undefined> {
    const url = new URL(part.uri, this.playlistUrl).toString();
    let res: Response | undefined;
    if (part.sequence !== undefined && this.prefetch.has(part.sequence)) {
      res = await (this.prefetch.get(part.sequence) as Promise<Response>).catch(() => undefined);
      this.prefetch.delete(part.sequence);
      if (res && !res.ok) res = undefined;
    }
    if (!res) {
      const headers: Record<string, string> = {};
      if (part.byteRange) {
        const start = part.byteRange.offset ?? 0;
        headers['range'] = `bytes=${start}-${start + part.byteRange.length - 1}`;
      }
      res = await this.raw(url, { headers });
      if (res.status === 404 || res.status === 410) return undefined;
      if (!res.ok) throw new LaneError(failureFor(res, url));
    }
    return toBytes(await res.arrayBuffer());
  }
}

/** Parts the playlist lists after `after` (the backlog a first tail request can take at once). */
export function catchUpParts(pl: MediaPlaylist, after: number): number {
  const newest = pl.parts.filter((p) => p.sequence !== undefined).at(-1)?.sequence;
  return newest === undefined ? 0 : Math.max(0, newest - after);
}

/** Give units without a publisher time one from the part's PROGRAM-DATE-TIME. */
export function stampProgramTime(units: AudioUnit[], programTimeMs: number | undefined): AudioUnit[] {
  if (programTimeMs === undefined || units.length === 0 || units.some((u) => u.publishedUnixMs !== undefined)) return units;
  let offset = 0;
  return units.map((u) => {
    const stamped = { ...u, publishedUnixMs: programTimeMs + (offset * 1000) / u.sampleRate };
    offset += u.frames;
    return stamped;
  });
}

/** Parts after the cursor, in playlist order. */
export function newParts(parts: readonly PlaylistPart[], cursor: { seq?: number; key: string } | undefined): PlaylistPart[] {
  if (!cursor) return [...parts];
  if (cursor.seq !== undefined) return parts.filter((p) => p.sequence !== undefined && p.sequence > (cursor.seq as number));
  const i = parts.findIndex((p) => `${p.msn}:${p.partIndex}` === cursor.key);
  return i < 0 ? [...parts] : parts.slice(i + 1);
}

export function failureFor(res: Response, url: string): LaneFailure {
  const path = (() => {
    try {
      return new URL(url).pathname;
    } catch {
      return url;
    }
  })();
  const alternates = alternatesFrom(res.headers);
  const extra = alternates.length ? { alternates } : {};
  switch (res.status) {
    case 410:
      return { kind: 'drain', status: 410, message: `${path}: the edge is draining (410)`, recoverable: false, ...extra };
    case 429:
      return { kind: 'overload', status: 429, message: `${path}: the edge is full (429)`, recoverable: false, ...extra };
    case 503:
      return { kind: 'unavailable', status: 503, message: `${path}: the edge has no source (503)`, recoverable: false, ...extra };
    case 404:
      return { kind: 'unavailable', status: 404, message: `${path}: not on this edge (404)`, recoverable: false, ...extra };
    default:
      return { kind: res.status >= 500 ? 'unavailable' : 'network', status: res.status, message: `${path}: HTTP ${res.status}`, recoverable: false, ...extra };
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
