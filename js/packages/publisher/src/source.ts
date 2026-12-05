// Prepares what the sender reads. The kit's sender generates a test signal
// or loops a raw S24LE file; it has no live input yet. So:
//   synthetic  -> --signal (decorrelated tones by default)
//   file       -> .wav (48 kHz) converted to S24LE; .s24le/.raw/.pcm used as is
//   stdin      -> raw interleaved S24LE read to EOF, then looped like a file

import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import type { SenderSource, SyntheticSignal } from './sender-args';
import { wavToS24le } from './wav';

export type SourceKind = 'file' | 'stdin' | 'synthetic';

export interface SourceOptions {
  source: SourceKind;
  path?: string;
  synthetic?: SyntheticSignal;
  channels: number;
  /** Where temporary PCM goes (default a new directory under the OS temp dir). */
  workDir?: string;
  stdin?: NodeJS.ReadableStream;
}

export interface PreparedSource {
  source: SenderSource;
  describe: string;
  cleanup: () => Promise<void>;
}

export class SourceError extends Error {
  override readonly name = 'SourceError';
}

const RAW_EXT = new Set(['.s24le', '.s24', '.raw', '.pcm']);

async function scratch(workDir?: string): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  if (workDir) return { dir: workDir, cleanup: async () => {} };
  const dir = await mkdtemp(join(tmpdir(), 'wavey-publisher-'));
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

function checkRawSize(bytes: number, channels: number, what: string): void {
  const frame = 3 * channels;
  if (bytes === 0) throw new SourceError(`${what} is empty`);
  if (bytes % frame !== 0) throw new SourceError(`${what}: ${bytes} bytes is not whole ${channels}-channel S24LE frames (${frame} bytes each)`);
}

export async function prepareSource(o: SourceOptions): Promise<PreparedSource> {
  if (o.source === 'synthetic') {
    const signal = o.synthetic ?? 'decorrelated';
    return { source: { kind: 'synthetic', signal }, describe: `synthetic ${signal}`, cleanup: async () => {} };
  }
  if (o.source === 'file') {
    if (!o.path) throw new SourceError('source "file" needs a path');
    const path = resolve(o.path);
    const ext = extname(path).toLowerCase();
    if (RAW_EXT.has(ext)) {
      const s = await stat(path).catch(() => null);
      if (!s?.isFile()) throw new SourceError(`no such file: ${path}`);
      checkRawSize(s.size, o.channels, path);
      return { source: { kind: 'pcm-s24le', path }, describe: `raw S24LE ${path}`, cleanup: async () => {} };
    }
    if (ext === '.wav' || ext === '.wave') {
      const { info, pcm } = wavToS24le(await readFile(path));
      if (info.channels !== o.channels) {
        throw new SourceError(`${path} has ${info.channels} channels; the stream has ${o.channels}`);
      }
      const s = await scratch(o.workDir);
      const out = join(s.dir, 'source.s24le');
      await writeFile(out, pcm, { mode: 0o600 });
      return {
        source: { kind: 'pcm-s24le', path: out },
        describe: `${path} (${(info.frames / 48_000).toFixed(1)} s, looped)`,
        cleanup: s.cleanup,
      };
    }
    throw new SourceError(
      `unsupported file type "${ext || '(none)'}": use a 48 kHz .wav, or raw S24LE (.s24le), e.g. ffmpeg -i in.mp3 -ar 48000 -ac ${o.channels} -f s24le out.s24le`,
    );
  }
  // stdin
  const input = o.stdin ?? process.stdin;
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of input) {
    const b = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    size += b.length;
    if (size > 2 * 1024 ** 3) throw new SourceError('stdin is larger than 2 GiB');
    parts.push(b);
  }
  checkRawSize(size, o.channels, 'stdin');
  const s = await scratch(o.workDir);
  const out = join(s.dir, 'stdin.s24le');
  await writeFile(out, Buffer.concat(parts), { mode: 0o600 });
  return { source: { kind: 'pcm-s24le', path: out }, describe: `stdin (${(size / (3 * o.channels * 48_000)).toFixed(1)} s, looped)`, cleanup: s.cleanup };
}
