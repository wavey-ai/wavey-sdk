// Build @wavey/listener into dist/: an ES module and an IIFE that defines
// the global WaveyListener. Then check the bundles: the IIFE exposes
// connect(), and the worklet module (built from minified class source)
// still evaluates and plays.

import { build } from 'esbuild';
import { mkdir, readFile, stat } from 'node:fs/promises';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outdir = path.join(root, 'dist');
await mkdir(outdir, { recursive: true });

const common = {
  entryPoints: [path.join(root, 'src/index.ts')],
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  sourcemap: true,
  legalComments: 'none',
  banner: { js: '/* @wavey/listener (wavey.io), powered by Needletail */' },
  logLevel: 'warning',
};

await build({ ...common, format: 'esm', outfile: path.join(outdir, 'wavey-listener.mjs') });
await build({ ...common, format: 'iife', globalName: 'WaveyListener', minify: true, outfile: path.join(outdir, 'wavey-listener.iife.js') });

// ---- checks ----
const iife = await readFile(path.join(outdir, 'wavey-listener.iife.js'), 'utf8');
const sandbox = { performance, URL, TextEncoder, TextDecoder, console };
sandbox.globalThis = sandbox;
vm.runInNewContext(iife, sandbox);
const api = sandbox.WaveyListener;
if (!api || typeof api.connect !== 'function') throw new Error('IIFE bundle does not expose WaveyListener.connect');

let Processor;
const posted = [];
class AudioWorkletProcessor {
  port = { onmessage: null, postMessage: (m) => posted.push(m) };
}
vm.runInNewContext(api.workletSource(), {
  AudioWorkletProcessor,
  sampleRate: 48000,
  currentTime: 0,
  Date,
  registerProcessor: (_n, cls) => {
    Processor = cls;
  },
});
const p = new Processor({ processorOptions: { channels: 2, capacityFrames: 4800, targetFrames: 64, slackFrames: 960 } });
p.port.onmessage({ data: { t: 'push', ch: [new Float32Array(128).fill(0.5), new Float32Array(128).fill(0.5)] } });
const out = [[new Float32Array(128), new Float32Array(128)]];
p.process([], out);
if (out[0][0][0] !== 0.5 || !posted.some((m) => m.t === 'started')) throw new Error('minified worklet module does not play');

for (const f of ['wavey-listener.mjs', 'wavey-listener.iife.js']) {
  const s = await stat(path.join(outdir, f));
  console.log(`dist/${f}  ${(s.size / 1024).toFixed(1)} KiB`);
}
console.log('bundle checks passed: WaveyListener.connect, worklet module (minified) plays');
