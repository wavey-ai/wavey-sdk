// The playout buffer. These classes run inside the AudioWorklet (their
// source is stringified into the worklet module, see worklet.ts), so they
// must stay self-contained: no imports, no references to module scope.

/** A planar Float32 ring buffer: one writer (port messages), one reader (process()). */
export class PlanarRing {
  readonly channels: number;
  readonly capacity: number;
  private readonly data: Float32Array[];
  private readIndex = 0;
  private writeIndex = 0;
  /** Frames written and read since creation (they only grow). */
  written = 0;
  read = 0;

  constructor(channels: number, capacity: number) {
    this.channels = channels;
    this.capacity = capacity;
    this.data = [];
    for (let c = 0; c < channels; c += 1) this.data.push(new Float32Array(capacity));
  }

  get size(): number {
    return this.written - this.read;
  }

  get free(): number {
    return this.capacity - this.size;
  }

  /** Append frames; returns how many fit. Missing channels repeat the last given one. */
  write(input: Float32Array[], frames?: number): number {
    const want = frames ?? (input[0] ? input[0].length : 0);
    const n = Math.min(want, this.free);
    if (n <= 0 || input.length === 0) return 0;
    for (let c = 0; c < this.channels; c += 1) {
      const src = input[Math.min(c, input.length - 1)] as Float32Array;
      const dst = this.data[c] as Float32Array;
      const first = Math.min(n, this.capacity - this.writeIndex);
      dst.set(src.subarray(0, first), this.writeIndex);
      if (first < n) dst.set(src.subarray(first, n), 0);
    }
    this.writeIndex = (this.writeIndex + n) % this.capacity;
    this.written += n;
    return n;
  }

  /** Append silence. */
  writeSilence(frames: number): number {
    const n = Math.min(frames, this.free);
    if (n <= 0) return 0;
    for (let c = 0; c < this.channels; c += 1) {
      const dst = this.data[c] as Float32Array;
      const first = Math.min(n, this.capacity - this.writeIndex);
      dst.fill(0, this.writeIndex, this.writeIndex + first);
      if (first < n) dst.fill(0, 0, n - first);
    }
    this.writeIndex = (this.writeIndex + n) % this.capacity;
    this.written += n;
    return n;
  }

  /** Copy up to `frames` frames into outputs (from offset), returning how many were copied. */
  readInto(outputs: Float32Array[], frames: number, offset = 0): number {
    const n = Math.min(frames, this.size);
    if (n <= 0) return 0;
    for (let c = 0; c < outputs.length; c += 1) {
      const dst = outputs[c] as Float32Array;
      const src = this.data[Math.min(c, this.channels - 1)] as Float32Array;
      const first = Math.min(n, this.capacity - this.readIndex);
      dst.set(src.subarray(this.readIndex, this.readIndex + first), offset);
      if (first < n) dst.set(src.subarray(0, n - first), offset + first);
    }
    this.readIndex = (this.readIndex + n) % this.capacity;
    this.read += n;
    return n;
  }

  /** Discard up to `frames` of the oldest frames. */
  skip(frames: number): number {
    const n = Math.min(frames, this.size);
    this.readIndex = (this.readIndex + n) % this.capacity;
    this.read += n;
    return n;
  }

  clear(): void {
    this.read = this.written;
    this.readIndex = this.writeIndex;
  }
}

/**
 * Playout policy, one decision per render quantum: wait until the buffer
 * holds the target, play, count an underrun and rebuffer when it runs dry,
 * and skip ahead when it holds far more than the target (latency creep).
 */
export class PlayoutController {
  target: number;
  /** Frames above the target that trigger a skip back to the target. */
  slack: number;
  state: 'idle' | 'buffering' | 'playing' = 'buffering';
  underruns = 0;
  droppedFrames = 0;
  silentFrames = 0;
  /** Silence played after audio first started: underrun gaps and the rebuffering after each (a subset of silentFrames). */
  stallFrames = 0;
  playedFrames = 0;
  /** Frame count (of played audio) at which audio first started, or -1. */
  firstAudioAt = -1;
  /** Length of the trim window, frames (the worklet uses 15 s: the live source refills in bursts about every 10 s). */
  windowFrames: number;
  /** Lowest buffer level seen in the current window, frames. */
  private windowMin = Infinity;
  private windowPlayed = 0;
  /** Frames dropped by the trim (subset of droppedFrames). */
  trimmedFrames = 0;

  constructor(target: number, slack: number, windowFrames = 48000) {
    this.target = target;
    this.slack = slack;
    this.windowFrames = windowFrames;
  }

  /**
   * Fill `outputs` with `frames` frames from `ring`. Returns the frames of real
   * audio written (the rest is silence).
   */
  render(ring: PlanarRing, outputs: Float32Array[], frames: number): number {
    if (this.state === 'idle') {
      for (const out of outputs) out.fill(0, 0, frames);
      return 0;
    }
    if (this.state === 'buffering') {
      if (ring.size >= Math.max(this.target, frames)) {
        this.state = 'playing';
        if (this.firstAudioAt < 0) this.firstAudioAt = this.playedFrames;
      } else {
        for (const out of outputs) out.fill(0, 0, frames);
        this.silentFrames += frames;
        if (this.firstAudioAt >= 0) this.stallFrames += frames;
        return 0;
      }
    }
    if (ring.size > this.target + this.slack + frames) {
      this.droppedFrames += ring.skip(ring.size - this.target);
    }
    // Trim: the lowest level over a window is margin that never got used. A
    // start backlog (or a burst) parked above the target stays there for ever
    // unless something removes it (measured 24 Nov: 75 ms held at a 60 ms
    // target, all of it latency). Keep the window's low point at half the
    // target; underruns raise the target, so the margin comes back when needed.
    if (ring.size < this.windowMin) this.windowMin = ring.size;
    this.windowPlayed += frames;
    if (this.windowPlayed >= this.windowFrames) {
      const excess = this.windowMin - Math.round(this.target / 2);
      if (excess >= frames && ring.size - excess >= frames) {
        const n = ring.skip(excess);
        this.droppedFrames += n;
        this.trimmedFrames += n;
      }
      this.windowMin = Infinity;
      this.windowPlayed = 0;
    }
    const got = ring.readInto(outputs, frames);
    if (got < frames) {
      for (const out of outputs) out.fill(0, got, frames);
      this.underruns += 1;
      this.silentFrames += frames - got;
      this.stallFrames += frames - got;
      this.state = 'buffering';
      this.windowMin = Infinity;
      this.windowPlayed = 0;
    }
    this.playedFrames += got;
    return got;
  }
}

/**
 * Publisher times attached to positions in the ring, so the worklet can say
 * which publisher instant it is playing (for the latency estimate).
 */
export class TimeMarks {
  private readonly at: number[] = [];
  private readonly pubMs: number[] = [];
  private readonly rate: number;

  constructor(rate: number) {
    this.rate = rate;
  }

  mark(writtenFrame: number, publishedUnixMs: number): void {
    this.at.push(writtenFrame);
    this.pubMs.push(publishedUnixMs);
    if (this.at.length > 4096) {
      this.at.shift();
      this.pubMs.shift();
    }
  }

  /** Publisher time of the frame at ring position `readFrame`, if a mark precedes it. */
  timeAt(readFrame: number): number | undefined {
    while (this.at.length > 1 && (this.at[1] as number) <= readFrame) {
      this.at.shift();
      this.pubMs.shift();
    }
    const at = this.at[0];
    const pub = this.pubMs[0];
    if (at === undefined || pub === undefined || at > readFrame) return undefined;
    return pub + ((readFrame - at) * 1000) / this.rate;
  }

  clear(): void {
    this.at.length = 0;
    this.pubMs.length = 0;
  }
}
