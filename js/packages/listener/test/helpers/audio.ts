// A fake Web Audio stack that runs the real worklet module in a vm, driven
// by a timer, so the listener can be tested end to end in Node.

import vm from 'node:vm';
import { resolveObjectURL } from 'node:buffer';

type Processor = {
  port: { onmessage: ((e: { data: unknown }) => void) | null; postMessage: (m: unknown) => void };
  process: (inputs: unknown, outputs: Float32Array[][]) => boolean;
};

export class FakeAudio {
  readonly rendered: number[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;
  private processors: Processor[] = [];
  private scope: { currentTime: number } & Record<string, unknown>;
  private registry = new Map<string, new (o: unknown) => Processor>();
  installed = false;
  private saved: unknown;

  constructor(readonly rate = 48000) {
    const self = this;
    class AudioWorkletProcessor {
      port = { onmessage: null as ((e: { data: unknown }) => void) | null, postMessage: (_m: unknown) => undefined as void };
    }
    this.scope = {
      AudioWorkletProcessor,
      sampleRate: rate,
      currentTime: 0,
      Date,
      registerProcessor: (name: string, cls: new (o: unknown) => Processor) => self.registry.set(name, cls),
    };
  }

  get AudioContext(): typeof AudioContext {
    const fake = this;
    class Ctx {
      sampleRate: number;
      state = 'running';
      baseLatency = 0.005;
      outputLatency = 0.01;
      destination = {};
      audioWorklet = {
        addModule: async (url: string) => {
          const blob = resolveObjectURL(url);
          if (!blob) throw new Error('no module');
          vm.runInNewContext(await blob.text(), fake.scope);
        },
      };
      constructor(o: { sampleRate: number }) {
        this.sampleRate = o.sampleRate;
      }
      get currentTime() {
        return fake.scope.currentTime;
      }
      createGain() {
        return { gain: { value: 1 }, connect: (x: unknown) => x };
      }
      async resume() {}
      async close() {
        this.state = 'closed';
        fake.stop();
      }
    }
    return Ctx as unknown as typeof AudioContext;
  }

  /** Install AudioWorkletNode globally and start rendering. */
  install(): void {
    const fake = this;
    this.saved = (globalThis as Record<string, unknown>)['AudioWorkletNode'];
    class Node {
      port: { onmessage: ((e: { data: unknown }) => void) | null; postMessage: (m: unknown, t?: unknown) => void };
      constructor(_ctx: unknown, name: string, options: unknown) {
        const Cls = fake.registry.get(name);
        if (!Cls) throw new Error(`no processor ${name}`);
        const p = new Cls(options);
        fake.processors.push(p);
        this.port = { onmessage: null, postMessage: (m: unknown) => p.port.onmessage?.({ data: m }) };
        p.port.postMessage = (m: unknown) => this.port.onmessage?.({ data: m });
      }
      connect(x: { connect?: unknown }) {
        return x;
      }
      disconnect() {}
    }
    (globalThis as Record<string, unknown>)['AudioWorkletNode'] = Node;
    this.installed = true;
    // Render 128 frames every 2 ms of real time (a little faster than real time).
    this.timer = setInterval(() => {
      for (const p of this.processors) {
        const out = [[new Float32Array(128), new Float32Array(128)]];
        p.process([], out);
        for (const v of out[0]![0]!) this.rendered.push(v);
      }
      this.scope.currentTime += 128 / this.rate;
    }, 2);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  uninstall(): void {
    this.stop();
    (globalThis as Record<string, unknown>)['AudioWorkletNode'] = this.saved;
  }
}
