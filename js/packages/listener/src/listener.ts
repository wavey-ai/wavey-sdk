// The Listener: one listen session, one edge at a time, one lane at a time.
//
//   connect(url, token)  ->  POST /v1/listen  ->  edges, stream, stats key
//   listener.play()      ->  AudioContext + worklet, lane on the best edge
//   lane -> units -> sequencer (dedupe, gaps) -> decoder -> worklet ring
//
// Edge moves: a drain (a redirected playlist/tail request, 410, or a move in
// a beacon answer) starts the same lane on another edge while the old one
// keeps playing; the sequencer drops what both deliver, and the old lane
// stops when the new one delivers. A failed edge (503, 429, timeouts) is
// replaced the same way, from the buffer.

import type { Lane, LanePreference, ListenEdge, ListenResponse, ListenStatsResponse } from '@wavey/protocol';
import { Emitter } from './emitter';
import { ListenerError, errorMessage } from './errors';
import { requestListen } from './api';
import { AudioOutput } from './audio/output';
import type { FromWorklet } from './audio/worklet';
import { AdaptiveTarget } from './audio/adaptive';
import { UnitDecoder, probeDecoder, type DecodedAudio, type DecoderSupport } from './decode/decoder';
import type { OpusWasmModule } from './decode/opus-wasm';
import { Sequencer } from './media/sequencer';
import type { AudioUnit, PcmFormat } from './media/unit';
import type { StreamCodec } from './media/opaque';
import type { Mp4Init } from './media/mp4';
import { HlsLane } from './lanes/hls';
import { WebTransportLane } from './lanes/webtransport';
import type { LaneFailure, LaneSink, MediaLane } from './lanes/lane';
import type { FecReceiver } from './aep1/receiver';
import { chooseLane } from './lane-select';
import { StatsBeacon } from './beacon';
import { Counters, LatencyWindow, buildStats, estimateLatencyMs, toBeaconSample, type ListenerStatsView } from './stats';

export const SDK_NAME = '@wavey/listener';
export const SDK_VERSION = '0.1.0';

export type ListenerState = 'idle' | 'connecting' | 'buffering' | 'playing' | 'moving' | 'stopped' | 'failed';

export interface StateEvent {
  state: ListenerState;
  previous: ListenerState;
  reason?: string;
}

export interface MoveEvent {
  from: { node: string; region: string };
  to: { node: string; region: string };
  lane: Lane;
  /** drain: the edge was draining; failover: it failed; api: a beacon answer asked for the move. */
  reason: 'drain' | 'failover' | 'api' | 'start';
  /** make-before-break: the old edge kept playing until the new one delivered. */
  seamless: boolean;
}

/**
 * The listener fell behind the live edge and jumped back to it.
 * behind: the lane said how far behind the edge it was (clock-free);
 * latency: playback latency (API-corrected clock) passed the bound;
 * buffer: the playout buffer held more than resyncBufferFactor x target.
 */
export interface ResyncEvent {
  reason: 'behind' | 'latency' | 'buffer';
  /** How far behind live the listener was when it resynced, ms. */
  behind_ms: number;
  /** Audio skipped by this resync, ms (also added to stats dropped_ms). */
  dropped_ms: number;
  /** Resyncs so far in this session. */
  resyncs: number;
}

export interface ListenerEvents {
  state: StateEvent;
  stats: ListenerStatsView;
  move: MoveEvent;
  error: ListenerError;
  resync: ResyncEvent;
}

export interface ConnectOptions {
  /** 'auto' (default), 'webtransport' or 'hls'. */
  lane?: LanePreference;
  /** Stream name; defaults to the token's grant. */
  stream?: string;
  /** Prefer this region's edges (e.g. 'ap-southeast'); default: the nearest to the caller. */
  region?: string;
  /** Optional allowlist of specific edge node names to play from (intersected with the stream's distribution edges). */
  edges?: string[];
  /** Start playing as soon as connected (needs a prior user gesture for audio). */
  autoPlay?: boolean;
  /** The SoundKit Opus WASM module (needed for 1 ms Opus Custom; optional for standard Opus). */
  opusWasm?: OpusWasmModule;
  /** A RaptorQ receiver factory for the WebTransport lane (music-audio-session-wasm). */
  fec?: () => FecReceiver;
  /** Let 'auto' pick WebTransport without a RaptorQ decoder (lower delay, lost datagrams stay lost). */
  allowUnrepairedWebTransport?: boolean;
  /** Initial playout target, ms (default: 40 on WebTransport, 60 on LL-HLS). */
  targetMs?: number;
  minTargetMs?: number;
  maxTargetMs?: number;
  /** LL-HLS read mode (default 'auto': Needletail tail batches, else standard parts). */
  hlsMode?: 'auto' | 'tail' | 'parts';
  /** Audio per LL-HLS tail request, ms (default 10). */
  hlsBatchMs?: number;
  /**
   * Resync to the live edge when the listener is this far behind it, ms
   * (default 2000; at least twice the playout target; 0 turns resync off).
   * The skipped audio is counted in stats dropped_ms and a 'resync' event.
   */
  resyncBehindMs?: number;
  /** Also resync when the playout buffer holds more than this many times the target (default 3). */
  resyncBufferFactor?: number;
  /** Bare PCM layout for opaque parts without SoundKit framing (default S24LE). */
  pcmFormat?: PcmFormat;
  volume?: number;
  /** Send stats beacons (default true). */
  beacon?: boolean;
  /** Edges tried before giving up (default 4). */
  maxEdgeAttempts?: number;
  /**
   * How long an edge that drained or failed is left out before it may be chosen again
   * (default 30,000 ms). A drained edge restarts and serves again; without this, two
   * moves in a rolling restart left no edge to move to.
   */
  edgeRetryAfterMs?: number;
  /** Client name sent to the API. */
  client?: { sdk?: string; version?: string };
  // Injection points (tests, non-browser runtimes).
  fetch?: typeof fetch;
  AudioContext?: typeof AudioContext;
  WebTransport?: typeof WebTransport;
  AudioDecoder?: typeof AudioDecoder;
}

interface ActiveLane {
  lane: MediaLane;
  edge: ListenEdge;
  id: number;
  delivered: boolean;
  /** Why this lane was started (for the move event). */
  reason: 'start' | 'drain' | 'failover' | 'api';
}

const STATS_EVENT_MS = 1000;
/** No second resync this soon after one (the jump needs a moment to reach the speaker). */
const RESYNC_COOLDOWN_MS = 1500;
/** A resync asked of a lane that never answered is forgotten after this long. */
const RESYNC_ANSWER_MS = 5000;

export class Listener extends Emitter<ListenerEvents> {
  readonly url: string;
  private readonly token: string;
  private readonly o: ConnectOptions;
  private readonly fetchImpl: typeof fetch;
  private listen: ListenResponse;
  private clockOffsetMs: number;
  private clockCorrected: boolean;
  private readonly decoderSupport: DecoderSupport;
  private laneKind: Lane;
  private laneReason: string;
  private triedHlsFallback = false;
  private _state: ListenerState = 'idle';
  private output: AudioOutput | undefined;
  private decoder: UnitDecoder | undefined;
  private readonly sequencer: Sequencer;
  private readonly adaptive: AdaptiveTarget;
  private readonly counters = new Counters();
  private readonly latency = new LatencyWindow();
  private beacon: StatsBeacon | undefined;
  private active: ActiveLane | undefined;
  private pending: ActiveLane | undefined;
  private laneSeq = 0;
  /** Bumped by every startOnNextEdge(): an older search that is still awaiting gives way. */
  private searchSeq = 0;
  /** Edges that failed, and when: left out for edgeRetryAfterMs. */
  private readonly failedEdges = new Map<string, number>();
  /** Edges that are draining, and when: still played until the move, not chosen for edgeRetryAfterMs. */
  private readonly drainingEdges = new Map<string, number>();
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private lastError: ListenerError | undefined;
  private attempts = 0;
  private timers: ReturnType<typeof setInterval>[] = [];
  private playStartedAt: number | undefined;
  private readonly listenRequestMs: number;
  private playlistPrefetch: { node: string; promise: Promise<Response>; abort: AbortController } | undefined;
  private firstAudioMs: number | undefined;
  private lastWorklet: Extract<FromWorklet, { t: 'stats' }> | undefined;
  private lastUnderruns = 0;
  private lastDropped = 0;
  private lastStalled = 0;
  private flacInit: Mp4Init | undefined;
  private onPageHide: (() => void) | undefined;
  private moving = false;
  private lastResyncAt = -Infinity;
  /** A resync asked of the active lane, until it reports the jump. */
  private resyncAsked: { reason: ResyncEvent['reason']; behindMs: number; at: number; lane: MediaLane } | undefined;
  /** Stats reports in a row with the buffer over its bound. */
  private overBuffer = 0;
  /** Latency-triggered resyncs that skipped (almost) nothing (a clock error, not lag): two in a row turn that trigger off. */
  private idleLatencyResyncs = 0;

  /** @internal Use connect(). */
  constructor(init: {
    url: string;
    token: string;
    options: ConnectOptions;
    listen: ListenResponse;
    clockOffsetMs: number;
    clockCorrected: boolean;
    listenRequestMs: number;
    decoder: DecoderSupport;
    lane: Lane;
    laneReason: string;
  }) {
    super();
    this.url = init.url;
    this.token = init.token;
    this.o = init.options;
    this.fetchImpl = init.options.fetch ?? globalThis.fetch.bind(globalThis);
    this.listen = init.listen;
    this.clockOffsetMs = init.clockOffsetMs;
    this.clockCorrected = init.clockCorrected;
    this.listenRequestMs = init.listenRequestMs;
    this.decoderSupport = init.decoder;
    this.laneKind = init.lane;
    this.laneReason = init.laneReason;
    const rate = init.listen.stream.sample_rate;
    this.sequencer = new Sequencer({ sampleRate: rate });
    const initial = init.options.targetMs ?? 30;
    this.adaptive = new AdaptiveTarget(
      { initialMs: initial, minMs: init.options.minTargetMs ?? 10, maxMs: init.options.maxTargetMs ?? 2000 },
      performance.now(),
    );
  }

  get state(): ListenerState {
    return this._state;
  }

  get sessionId(): string {
    return this.listen.session_id;
  }

  get stream(): ListenResponse['stream'] {
    return this.listen.stream;
  }

  /** The edge being played, once play() has started. */
  get edge(): ListenEdge | undefined {
    return this.active?.edge;
  }

  get lane(): Lane {
    return this.laneKind;
  }

  /** Why this lane was chosen. */
  get laneChoice(): string {
    return this.laneReason;
  }

  get edges(): readonly ListenEdge[] {
    return this.listen.edges;
  }

  private setState(state: ListenerState, reason?: string): void {
    if (state === this._state) return;
    const previous = this._state;
    this._state = state;
    this.emit('state', { state, previous, ...(reason !== undefined ? { reason } : {}) });
  }

  private raise(error: ListenerError): void {
    this.lastError = error;
    this.emit('error', error);
  }

  /** Start audio. Call from a user gesture (click, keypress): browsers keep audio suspended until one. */
  async play(): Promise<void> {
    if (this._state === 'stopped' || this._state === 'failed') throw new ListenerError('stopped', 'this listener has stopped; connect again');
    if (this.output) return;
    this.playStartedAt = performance.now();
    this.setState('connecting');
    this.prefetchPlaylist();
    const stream = this.listen.stream;
    this.output = new AudioOutput({
      sampleRate: stream.sample_rate,
      channels: stream.channels,
      targetMs: this.adaptive.targetMs,
      slackMs: this.slackMs(),
      volume: this.o.volume ?? 1,
      ...(this.o.AudioContext ? { AudioContext: this.o.AudioContext } : {}),
      onMessage: (m) => this.onWorklet(m),
    });
    try {
      await this.output.start();
    } catch (error) {
      // stop() during start closes the context under it: that is not an audio failure.
      if (this.isOver()) return;
      const e = error instanceof ListenerError ? error : new ListenerError('audio_error', errorMessage(error), { cause: error });
      this.fail(e);
      throw e;
    }
    // stop() while the audio started: nothing more to do (resolve, as stop() was asked for).
    if (this.isOver()) {
      if ((this._state as ListenerState) === 'failed') throw this.lastError ?? new ListenerError('no_edges', 'no edge could serve the stream');
      return;
    }
    this.decoder = new UnitDecoder(
      {
        ...(this.o.opusWasm ? { opusWasm: this.o.opusWasm } : {}),
        ...(this.o.AudioDecoder ? { AudioDecoder: this.o.AudioDecoder } : {}),
      },
      (audio) => this.onDecoded(audio),
      (error) => {
        this.counters.failedUnits += 1;
        if (this.counters.failedUnits === 1 || this.counters.failedUnits % 100 === 0) {
          this.raise(new ListenerError('media_error', `decode failed: ${error.message}`, { cause: error }));
        }
      },
    );
    this.startTimers();
    await this.startOnNextEdge('start', 'start');
    // startOnNextEdge may have failed the listener (TS cannot see that across the await).
    if ((this._state as ListenerState) === 'failed') {
      throw this.lastError ?? new ListenerError('no_edges', 'no edge could serve the stream');
    }
  }

  /**
   * Send the first edge's playlist request now, while the audio context and
   * worklet start (measured 24 Nov: ~250 ms between play() and the lane's
   * first request, all of it serial before this).
   */
  private prefetchPlaylist(): void {
    if (this.laneKind !== 'hls') return;
    const edge = this.nextEdge();
    const url = edge?.lanes.hls?.url;
    if (!edge || !url) return;
    try {
      const u = new URL(url);
      if (!u.searchParams.has('CMCD')) u.searchParams.set('CMCD', `sid="${this.listen.session_id}"`);
      const abort = new AbortController();
      const promise = this.fetchImpl(u.toString(), { cache: 'no-store', signal: abort.signal });
      promise.catch(() => undefined);
      this.playlistPrefetch = { node: edge.node, promise, abort };
    } catch {
      // A bad URL fails later, in the lane, with the usual error.
    }
  }

  /** stop() was called or the listener failed (state checks TS narrows away across awaits). */
  private isOver(): boolean {
    const s = this._state as ListenerState;
    return s === 'stopped' || s === 'failed';
  }

  /** Stop playing, send the last beacon and release everything. */
  async stop(): Promise<void> {
    if (this._state === 'stopped') return;
    this.teardown();
    this.setState('stopped');
    await this.output?.close();
    this.output = undefined;
  }

  setVolume(volume: number): void {
    this.output?.setVolume(volume);
  }

  /** Current statistics (also emitted every second as 'stats'). */
  stats(): ListenerStatsView {
    const now = performance.now();
    const w = this.lastWorklet;
    const rate = this.output?.sampleRate ?? this.listen.stream.sample_rate;
    return buildStats(
      {
        sessionId: this.listen.session_id,
        lane: this.active?.lane.kind ?? this.laneKind,
        edge: this.active?.edge.node ?? '',
        region: this.active?.edge.region ?? '',
        playing: this._state === 'playing',
        targetMs: this.adaptive.targetMs,
        ...(w ? { bufferMs: (w.buffered * 1000) / rate } : {}),
        ...(this.latency.median(now) !== undefined ? { latencyMs: this.latency.median(now) as number } : {}),
        ...(this.latency.p95(now) !== undefined ? { latencyP95Ms: this.latency.p95(now) as number } : {}),
        ...(this.firstAudioMs !== undefined ? { firstAudioMs: this.firstAudioMs } : {}),
        clockOffsetMs: this.clockOffsetMs,
        clockCorrected: this.clockCorrected,
        codec: this.listen.stream.codec,
        ...(this.decoderSupport.via ? { decoder: this.decoderSupport.via } : {}),
      },
      this.counters,
      rate,
      Date.now(),
    );
  }

  // ---- lanes and edges ----

  private slackMs(): number {
    return Math.max(20, this.adaptive.targetMs * 0.5);
  }

  private edgeRetryAfterMs(): number {
    return this.o.edgeRetryAfterMs ?? 30_000;
  }

  /** Forgets drained and failed edges once edgeRetryAfterMs has passed. */
  private pruneLeftOut(): void {
    const cutoff = performance.now() - this.edgeRetryAfterMs();
    for (const set of [this.failedEdges, this.drainingEdges]) {
      for (const [node, at] of set) if (at <= cutoff) set.delete(node);
    }
  }

  private nextEdge(): ListenEdge | undefined {
    this.pruneLeftOut();
    return this.listen.edges.find(
      (e) =>
        !this.failedEdges.has(e.node) &&
        !this.drainingEdges.has(e.node) &&
        e.node !== this.active?.edge.node &&
        e.node !== this.pending?.edge.node,
    );
  }

  private async refreshEdges(): Promise<void> {
    this.pruneLeftOut();
    const exclude = [...new Set([...this.failedEdges.keys(), ...this.drainingEdges.keys(), ...(this.active ? [this.active.edge.node] : [])])];
    try {
      const result = await requestListen(
        this.url,
        this.token,
        { lane: this.o.lane ?? 'auto', ...(this.o.stream ? { stream: this.o.stream } : {}), ...(this.o.region ? { region: this.o.region } : {}), ...(this.o.edges?.length ? { edges: this.o.edges } : {}), exclude_edges: exclude, client: clientInfo(this.o) },
        this.fetchImpl,
      );
      // Keep the session (beacons) but take the fresh edge list.
      this.listen = { ...this.listen, edges: result.response.edges };
      if (result.clockCorrected) {
        this.clockOffsetMs = result.clockOffsetMs;
        this.clockCorrected = true;
      }
    } catch {
      // The token may have expired (exp gates only the first connect): use the edges we have.
    }
  }

  private async startOnNextEdge(reason: string, why: ActiveLane['reason'], preferred?: ListenEdge[]): Promise<void> {
    const maxAttempts = this.o.maxEdgeAttempts ?? 4;
    const search = ++this.searchSeq;
    const superseded = () => search !== this.searchSeq;
    if (preferred?.length) {
      // The API's choice goes first, also for edges already in the list.
      const named = new Set(preferred.map((e) => e.node));
      this.listen = { ...this.listen, edges: [...preferred, ...this.listen.edges.filter((e) => !named.has(e.node))] };
    }
    while (this._state !== 'stopped' && this._state !== 'failed') {
      let edge = this.nextEdge();
      if (!edge && this.active) {
        await this.refreshEdges();
        if (superseded()) return;
        edge = this.nextEdge();
      }
      if (!edge || this.attempts >= maxAttempts) {
        if (this.active && !this.failedEdges.has(this.active.edge.node)) {
          // Nowhere better to go: keep playing where we are (a draining edge still serves).
          // If it is draining, look again once the edges left out may be back.
          this.moving = false;
          this.attempts = 0;
          if (this.drainingEdges.has(this.active.edge.node)) this.scheduleRetry(this.active);
          this.setState(this.lastWorklet?.state === 'playing' ? 'playing' : 'buffering', `staying on ${this.active.edge.node}: ${reason}`);
          return;
        }
        if (this.laneKind === 'webtransport' && this.counters.receivedParts === 0 && !this.triedHlsFallback) {
          this.triedHlsFallback = true;
          if (await this.fallBackToHls(reason)) {
            if (superseded()) return;
            continue;
          }
        }
        this.fail(new ListenerError('no_edges', `no edge could serve the stream (${reason}; tried ${this.attempts})`));
        return;
      }
      this.attempts += 1;
      try {
        await this.startLane(edge, reason, why);
        return;
      } catch (error) {
        // A newer search stopped this lane on purpose: not the edge's fault.
        if (superseded()) return;
        this.failedEdges.set(edge.node, performance.now());
        this.raise(new ListenerError('media_error', `edge ${edge.node} (${edge.region}) failed to start: ${errorMessage(error)}`, { cause: error }));
      }
    }
  }

  /**
   * WebTransport connected (or not) but no edge sent a datagram: ask the API
   * for LL-HLS edges and play those. Measured 24 Nov: the edges run
   * --edge-webtransport and accept the session, but send no AEP1 datagrams
   * for a stream that reaches them as parts, so a WebTransport-only listener
   * ended in no_edges.
   */
  private async fallBackToHls(reason: string): Promise<boolean> {
    try {
      const result = await requestListen(
        this.url,
        this.token,
        { lane: 'hls', ...(this.o.stream ? { stream: this.o.stream } : {}), ...(this.o.region ? { region: this.o.region } : {}), ...(this.o.edges?.length ? { edges: this.o.edges } : {}), client: clientInfo(this.o) },
        this.fetchImpl,
      );
      const edges = result.response.edges.filter((e) => e.lanes.hls);
      if (edges.length === 0) return false;
      for (const entry of [this.active, this.pending]) entry?.lane.stop();
      this.active = undefined;
      this.pending = undefined;
      this.listen = { ...this.listen, edges };
      this.failedEdges.clear();
      this.attempts = 0;
      this.moving = false;
      this.laneKind = 'hls';
      this.laneReason = `webtransport delivered no audio (${reason}); fell back to LL-HLS`;
      return true;
    } catch {
      return false;
    }
  }

  private makeLane(edge: ListenEdge, sink: LaneSink): MediaLane {
    const stream = this.listen.stream;
    const kind: Lane = this.laneKind === 'webtransport' && edge.lanes.wt ? 'webtransport' : edge.lanes.hls ? 'hls' : 'webtransport';
    if (kind === 'webtransport' && edge.lanes.wt) {
      const wt = edge.lanes.wt;
      return new WebTransportLane({
        url: wt.url,
        ...(wt.cert_hashes ? { certHashes: wt.cert_hashes } : {}),
        ...(wt.aep1_session_id ? { aep1SessionId: wt.aep1_session_id } : {}),
        ...(this.listen.edge_ticket ? { edgeTicket: this.listen.edge_ticket } : {}),
        ...(this.o.fec ? { fec: this.o.fec() } : {}),
        ...(this.o.WebTransport ? { WebTransport: this.o.WebTransport } : {}),
        sink,
      });
    }
    if (!edge.lanes.hls) throw new ListenerError('unsupported', `edge ${edge.node} offers no lane this listener can use`);
    const prefetch = this.takePrefetch(edge);
    return new HlsLane({
      url: edge.lanes.hls.url,
      sessionId: this.listen.session_id,
      hints: {
        codec: stream.codec as StreamCodec,
        channels: stream.channels,
        sampleRate: stream.sample_rate,
        frameSamples: Math.max(1, Math.round((stream.frame_us * stream.sample_rate) / 1_000_000)),
        ...(this.o.pcmFormat ? { pcm: this.o.pcmFormat } : {}),
      },
      fetch: this.fetchImpl,
      sink,
      startBehindMs: this.adaptive.targetMs,
      batchMs: this.o.hlsBatchMs ?? 5,
      ...(prefetch ? { playlistPrefetch: prefetch } : {}),
      mode: this.o.hlsMode ?? 'auto',
      behindProbeMs: Math.min(500, this.resyncBoundMs() / 2),
    });
  }

  private takePrefetch(edge: ListenEdge): Promise<Response> | undefined {
    const p = this.playlistPrefetch;
    this.playlistPrefetch = undefined;
    if (!p) return undefined;
    if (p.node !== edge.node) {
      p.abort.abort();
      return undefined;
    }
    return p.promise;
  }

  private async startLane(edge: ListenEdge, reason: string, why: ActiveLane['reason']): Promise<void> {
    const id = ++this.laneSeq;
    const entry: ActiveLane = { lane: undefined as unknown as MediaLane, edge, id, delivered: false, reason: why };
    const sink: LaneSink = {
      units: (units, received) => this.onUnits(entry, units, received),
      lost: (parts) => {
        if (this.isCurrent(entry)) this.counters.lostParts += parts;
      },
      arrival: (gapMs) => {
        if (!this.isCurrent(entry)) return;
        const change = this.adaptive.observeArrivalGap(gapMs, performance.now());
        if (change) this.output?.setTarget(change.toMs, this.slackMs());
      },
      init: (init) => {
        this.flacInit = init;
        this.decoder?.close();
        this.decoder = new UnitDecoder(
          {
            ...(this.o.opusWasm ? { opusWasm: this.o.opusWasm } : {}),
            ...(this.o.AudioDecoder ? { AudioDecoder: this.o.AudioDecoder } : {}),
            ...(init.codec === 'flac' ? { flacDescription: init.description } : {}),
            ...(init.codec === 'opus' ? { opusDescription: init.description } : {}),
          },
          (audio) => this.onDecoded(audio),
          (error) => {
            this.counters.failedUnits += 1;
            if (this.counters.failedUnits === 1) this.raise(new ListenerError('media_error', `decode failed: ${error.message}`, { cause: error }));
          },
        );
      },
      failure: (failure) => this.onLaneFailure(entry, failure),
      resynced: (skipped) => this.onLaneResynced(entry, skipped),
    };
    entry.lane = this.makeLane(edge, sink);
    const moving = this.active !== undefined;
    if (moving) {
      // Only one move target at a time: a newer one replaces (and stops) an older one.
      if (this.pending && this.pending !== entry) this.pending.lane.stop();
      this.pending = entry;
      this.setState('moving', reason);
    } else {
      this.active = entry;
    }
    try {
      await entry.lane.start();
    } catch (error) {
      if (this.pending === entry) this.pending = undefined;
      if (this.active === entry) this.active = undefined;
      throw error;
    }
    if (this.isOver()) {
      // stop() (or a failure) happened while the lane was connecting.
      entry.lane.stop();
      return;
    }
    if (!moving) {
      this.attempts = 0;
      this.setState('buffering', reason);
      this.startBeacon();
    }
  }

  private isCurrent(entry: ActiveLane): boolean {
    return this.active === entry || this.pending === entry;
  }

  private onUnits(entry: ActiveLane, units: AudioUnit[], received: { bytes: number; parts: number; behindMs?: number }): void {
    if (!this.isCurrent(entry)) return;
    if (this.active === entry && received.behindMs !== undefined && received.behindMs > this.resyncBoundMs()) {
      this.requestResync('behind', received.behindMs);
    }
    if (this.pending === entry && !entry.delivered) {
      // make-before-break: the new edge delivers, the old one goes.
      entry.delivered = true;
      const old = this.active;
      this.active = entry;
      this.pending = undefined;
      old?.lane.stop();
      this.counters.moves += 1;
      this.attempts = 0;
      this.moving = false;
      if (old) {
        this.emit('move', {
          from: { node: old.edge.node, region: old.edge.region },
          to: { node: entry.edge.node, region: entry.edge.region },
          lane: entry.lane.kind,
          reason: entry.reason,
          seamless: !this.failedEdges.has(old.edge.node),
        });
      }
      this.setState(this.lastWorklet?.state === 'playing' ? 'playing' : 'buffering');
    }
    if (this.pending && this.active === entry) {
      // The old edge still feeds during a move; the sequencer drops what both send.
    }
    entry.delivered = true;
    this.counters.receivedParts += received.parts;
    this.counters.bytes += received.bytes;
    if (entry.lane instanceof WebTransportLane) this.counters.repairIgnored = entry.lane.counters.repairIgnored;
    const decoder = this.decoder;
    if (!decoder) return;
    for (const unit of units) {
      const decision = this.sequencer.accept(unit);
      if (!decision.play) {
        this.counters.duplicates += 1;
        continue;
      }
      if (decision.lostSamples > 0 && unit.frames > 0) {
        this.counters.lostParts += Math.max(1, Math.round(decision.lostSamples / unit.frames));
      }
      decoder.decode(unit, decision.gapSamples);
    }
  }

  private onDecoded(audio: DecodedAudio): void {
    const output = this.output;
    if (!output) return;
    this.counters.decodedUnits += 1;
    if (audio.sampleRate !== output.sampleRate) {
      this.counters.failedUnits += 1;
      if (this.counters.failedUnits === 1) {
        this.raise(new ListenerError('media_error', `stream audio is ${audio.sampleRate} Hz but the output runs at ${output.sampleRate} Hz (no resampler)`));
      }
      return;
    }
    if (audio.gapBeforeFrames) output.gap(audio.gapBeforeFrames);
    output.push(audio.channels, audio.publishedUnixMs);
  }

  private onLaneFailure(entry: ActiveLane, failure: LaneFailure): void {
    if (!this.isCurrent(entry) || this._state === 'stopped') return;
    if (failure.recoverable) {
      // A drain that still serves media: move without a gap.
      if (failure.kind === 'drain' && this.active === entry && !this.moving) {
        this.moving = true;
        this.drainingEdges.set(entry.edge.node, performance.now());
        void this.startOnNextEdge(`edge ${entry.edge.node} is draining`, 'drain');
      }
      return;
    }
    this.failedEdges.set(entry.edge.node, performance.now());
    entry.lane.stop();
    if (this.pending === entry) {
      this.pending = undefined;
      void this.startOnNextEdge(`move target ${entry.edge.node} failed: ${failure.message}`, this.active?.reason === 'start' ? 'failover' : 'drain');
      return;
    }
    // The playing edge is gone: play out the buffer while the next edge starts.
    // A move already under way (its target still connecting) takes over instead.
    if (this.pending) {
      this.moving = true;
      return;
    }
    this.moving = true;
    void this.startOnNextEdge(`edge ${entry.edge.node}: ${failure.message}`, 'failover');
  }

  /** Still on a draining edge with nowhere to go: try again when the edges left out may be back. */
  private scheduleRetry(entry: ActiveLane): void {
    if (this.retryTimer !== undefined) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (this.isOver() || this.moving || this.active !== entry || this.pending) return;
      this.moving = true;
      void this.startOnNextEdge(`edge ${entry.edge.node} is still draining`, 'drain');
    }, Math.min(this.edgeRetryAfterMs(), 5_000) + 50);
  }

  private onBeaconMove(move: NonNullable<ListenStatsResponse['move']>): void {
    if (this.moving || !this.active) return;
    this.moving = true;
    this.drainingEdges.set(this.active.edge.node, performance.now());
    void this.startOnNextEdge(`the API asked for a move (${move.reason})`, 'api', move.edges);
  }

  // ---- worklet, stats, beacons ----

  private onWorklet(m: FromWorklet): void {
    const now = performance.now();
    if (m.t === 'started') {
      if (this.firstAudioMs === undefined && this.playStartedAt !== undefined) {
        this.firstAudioMs = now - this.playStartedAt + this.listenRequestMs + (this.output?.outputLatencyMs ?? 0);
      }
      if (this._state !== 'moving') this.setState('playing');
      return;
    }
    this.lastWorklet = m;
    if (m.underruns > this.lastUnderruns) {
      this.counters.underruns += m.underruns - this.lastUnderruns;
      this.lastUnderruns = m.underruns;
      const change = this.adaptive.underrun(now);
      if (change) this.output?.setTarget(change.toMs, this.slackMs());
      if (this._state === 'playing') this.setState('buffering', 'underrun');
    } else if (m.state === 'playing' && this._state === 'buffering') {
      this.setState('playing');
    }
    if (m.dropped > this.lastDropped) {
      this.counters.droppedFrames += m.dropped - this.lastDropped;
      this.lastDropped = m.dropped;
    }
    if (m.stalled !== undefined && m.stalled > this.lastStalled) {
      this.counters.stallFrames += m.stalled - this.lastStalled;
      this.lastStalled = m.stalled;
    }
    if (m.playingPubMs !== undefined && m.state === 'playing') {
      this.latency.add(
        estimateLatencyMs({
          wallMs: m.wallMs,
          clockOffsetMs: this.clockOffsetMs,
          outputLatencyMs: this.output?.outputLatencyMs ?? 0,
          playingPubMs: m.playingPubMs,
        }),
        now,
      );
    }
    this.checkPlayout(m, now);
  }

  // ---- resync to the live edge ----

  /** How far behind live the listener may fall before it resyncs, ms. */
  private resyncBoundMs(): number {
    const ms = this.o.resyncBehindMs ?? 2000;
    return ms > 0 ? Math.max(ms, 2 * this.adaptive.targetMs) : Infinity;
  }

  /** Buffer and latency bounds, checked on each worklet report (10 a second). */
  private checkPlayout(m: Extract<FromWorklet, { t: 'stats' }>, now: number): void {
    const bound = this.resyncBoundMs();
    if (bound === Infinity || m.state !== 'playing') {
      this.overBuffer = 0;
      return;
    }
    const rate = this.output?.sampleRate ?? this.listen.stream.sample_rate;
    const bufferedMs = (m.buffered * 1000) / rate;
    const target = this.adaptive.targetMs;
    if (bufferedMs > (this.o.resyncBufferFactor ?? 3) * target) this.overBuffer += 1;
    else this.overBuffer = 0;
    if (this.overBuffer >= 2 && now - this.lastResyncAt >= RESYNC_COOLDOWN_MS) {
      // What is late sits in the buffer: drop it down to the target (the worklet counts it as dropped).
      this.overBuffer = 0;
      this.output?.trim(target);
      this.resynced('buffer', bufferedMs - target, bufferedMs - target, now);
      return;
    }
    // Playback latency needs a corrected clock; it catches what the lane cannot see (WebTransport, a stalled reader).
    if (!this.clockCorrected || this.idleLatencyResyncs >= 2) return;
    const latency = this.latency.median(now);
    if (latency !== undefined && latency > bound) this.requestResync('latency', latency);
  }

  private requestResync(reason: ResyncEvent['reason'], behindMs: number): void {
    const now = performance.now();
    const active = this.active;
    if (!active || this.isOver() || now - this.lastResyncAt < RESYNC_COOLDOWN_MS) return;
    if (this.resyncAsked && now - this.resyncAsked.at < RESYNC_ANSWER_MS && this.resyncAsked.lane === active.lane) return;
    this.lastResyncAt = now;
    if (active.lane.resync) {
      this.resyncAsked = { reason, behindMs, at: now, lane: active.lane };
      active.lane.resync();
      return;
    }
    // A lane that is always live (WebTransport datagrams): what is late sits in the playout buffer.
    const rate = this.output?.sampleRate ?? this.listen.stream.sample_rate;
    const bufferedMs = this.lastWorklet ? (this.lastWorklet.buffered * 1000) / rate : 0;
    this.output?.trim(this.adaptive.targetMs);
    this.resynced(reason, behindMs, Math.max(0, bufferedMs - this.adaptive.targetMs), now);
  }

  private onLaneResynced(entry: ActiveLane, skipped: { parts: number; ms: number }): void {
    const asked = this.resyncAsked;
    this.resyncAsked = undefined;
    if (this.active !== entry || this.isOver()) return;
    const reason = asked?.reason ?? 'behind';
    // A latency resync that found the lane (nearly) live: the clock is wrong, not the listener late.
    if (reason === 'latency') this.idleLatencyResyncs = skipped.ms < this.resyncBoundMs() / 4 ? this.idleLatencyResyncs + 1 : 0;
    const rate = this.output?.sampleRate ?? this.listen.stream.sample_rate;
    this.counters.droppedFrames += Math.round((skipped.ms * rate) / 1000);
    this.resynced(reason, asked?.behindMs ?? skipped.ms, skipped.ms, performance.now());
  }

  private resynced(reason: ResyncEvent['reason'], behindMs: number, droppedMs: number, now: number): void {
    this.lastResyncAt = now;
    this.counters.resyncs += 1;
    // Latency samples from before the jump would trigger the next one.
    this.latency.clear();
    this.emit('resync', { reason, behind_ms: Math.round(behindMs), dropped_ms: Math.round(droppedMs), resyncs: this.counters.resyncs });
  }

  private startTimers(): void {
    this.timers.push(
      setInterval(() => {
        const change = this.adaptive.tick(performance.now());
        if (change) this.output?.setTarget(change.toMs, this.slackMs());
        this.emit('stats', this.stats());
      }, STATS_EVENT_MS),
    );
  }

  private startBeacon(): void {
    if (this.beacon || this.o.beacon === false) return;
    const nav = (globalThis as { navigator?: Navigator }).navigator;
    this.beacon = new StatsBeacon({
      url: this.listen.stats_url,
      sessionId: this.listen.session_id,
      statsKey: this.listen.stats_key,
      fetch: this.fetchImpl,
      ...(nav?.sendBeacon ? { sendBeacon: (url: string, data: BodyInit) => nav.sendBeacon(url, data) } : {}),
      onMove: (move) => this.onBeaconMove(move),
    });
    const interval = Math.max(1, this.listen.stats_interval_s || 5) * 1000;
    this.timers.push(
      setInterval(() => {
        this.beacon?.add(toBeaconSample(this.stats()));
        void this.beacon?.flush();
      }, interval),
    );
    const g = globalThis as { addEventListener?: (t: string, f: () => void) => void };
    if (g.addEventListener) {
      this.onPageHide = () => this.beacon?.final(toBeaconSample(this.stats()));
      g.addEventListener('pagehide', this.onPageHide);
    }
  }

  private teardown(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    if (this.retryTimer !== undefined) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.playlistPrefetch?.abort.abort();
    this.playlistPrefetch = undefined;
    this.active?.lane.stop();
    this.pending?.lane.stop();
    if (this.beacon) {
      const last = toBeaconSample({ ...this.stats(), playing: false });
      this.beacon.final(last);
    }
    const g = globalThis as { removeEventListener?: (t: string, f: () => void) => void };
    if (this.onPageHide && g.removeEventListener) g.removeEventListener('pagehide', this.onPageHide);
    this.decoder?.close();
    this.decoder = undefined;
  }

  private fail(error: ListenerError): void {
    this.raise(error);
    this.teardown();
    this.setState('failed', error.message);
    void this.output?.close();
    this.output = undefined;
  }
}

function clientInfo(o: ConnectOptions): { sdk: string; version: string; platform?: string } {
  const ua = (globalThis as { navigator?: { userAgent?: string } }).navigator?.userAgent;
  return {
    sdk: o.client?.sdk ?? SDK_NAME,
    version: o.client?.version ?? SDK_VERSION,
    ...(ua ? { platform: ua.slice(0, 256) } : {}),
  };
}

/**
 * Connect to a Wavey stream: exchange the access token for edges, check this
 * page can decode the stream and pick a lane. Call listener.play() from a
 * user gesture to start audio (or pass autoPlay when one already happened).
 */
export async function connect(url: string, token: string, options: ConnectOptions = {}): Promise<Listener> {
  if (!url) throw new ListenerError('listen_failed', 'connect(url, token): url is required (e.g. https://api.wavey.io)');
  if (!token) throw new ListenerError('unauthorized', 'connect(url, token): token is required (an access token with a listen grant)');
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const started = performance.now();
  const result = await requestListen(
    url,
    token,
    { lane: options.lane ?? 'auto', ...(options.stream ? { stream: options.stream } : {}), ...(options.region ? { region: options.region } : {}), ...(options.edges?.length ? { edges: options.edges } : {}), client: clientInfo(options) },
    fetchImpl,
  );
  const listenRequestMs = performance.now() - started;
  const listen = result.response;
  if (listen.edges.length === 0) throw new ListenerError('no_edges', 'the stream has no edge serving it right now');
  const decoder = await probeDecoder(listen.stream, {
    ...(options.opusWasm ? { opusWasm: options.opusWasm } : {}),
    ...(options.AudioDecoder ? { AudioDecoder: options.AudioDecoder } : {}),
  });
  const hasWebTransport = Boolean(options.WebTransport ?? (globalThis as { WebTransport?: unknown }).WebTransport);
  const choice = chooseLane({
    preference: options.lane ?? 'auto',
    edge: listen.edges[0] as ListenEdge,
    hasWebTransport,
    decoder,
    hasFec: Boolean(options.fec),
    allowUnrepairedWebTransport: options.allowUnrepairedWebTransport ?? false,
  });
  if (!choice.ok) throw new ListenerError(choice.code, choice.reason);
  const listener = new Listener({
    url,
    token,
    options,
    listen,
    clockOffsetMs: result.clockOffsetMs,
    clockCorrected: result.clockCorrected,
    listenRequestMs,
    decoder,
    lane: choice.lane,
    laneReason: choice.reason,
  });
  if (options.autoPlay) await listener.play();
  return listener;
}
