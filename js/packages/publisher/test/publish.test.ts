import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PublishResponse } from '@wavey/protocol';
import { SenderSupervisor, backoffDelay, parseSenderReport, prepareSource, publish, renewDelayMs, type PublisherStats } from '../src';

const FAKE = resolve(__dirname, 'fixtures/fake-sender.mjs');
let dir: string;
let log: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wavey-pub-test-'));
  log = join(dir, 'argv.ndjson');
  process.env.FAKE_SENDER_LOG = log;
});
afterEach(async () => {
  delete process.env.FAKE_SENDER_MODE;
  delete process.env.FAKE_SENDER_LOG;
  await rm(dir, { recursive: true, force: true });
});

const runs = async () => (await readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]);

function session(over: Partial<PublishResponse> = {}): PublishResponse {
  return {
    stream: { id: 'str_1', name: 'main', codec: 'opus', frame_us: 10000, bitrate: 128000, channels: 2, sample_rate: 48000 },
    mesh_stream_id: '3001',
    ingest: [{ host: '127.0.0.1', port: 27100, proto: 'aep1-udp', role: 'primary', region: 'us-east' }],
    epoch_samples: 480,
    codec: 'opus',
    admitted: '127.0.0.1',
    ready: true,
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    ...over,
  };
}

function api(answers: PublishResponse[]) {
  const calls: { url: string; auth: string; body: unknown }[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    calls.push({ url, auth: (init.headers as Record<string, string>).Authorization ?? '', body: JSON.parse(String(init.body)) });
    const a = answers[Math.min(calls.length - 1, answers.length - 1)];
    return new Response(JSON.stringify(a), { status: 200 });
  };
  return { fetch, calls };
}

describe('publish', () => {
  it('calls /v1/publish, waits while not ready, and runs the sender with the plan', async () => {
    process.env.FAKE_SENDER_MODE = 'run';
    const { fetch, calls } = api([session({ ready: false, retry_after_s: 1 }), session()]);
    const pub = await publish('https://api.example.test/', 'tok', { source: 'synthetic', synthetic: 'sine', sender: FAKE, fetch, statsIntervalMs: 50 });
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe('https://api.example.test/v1/publish');
    expect(calls[0]?.auth).toBe('Bearer tok');
    expect(calls[0]?.body).toMatchObject({ client: { sdk: '@wavey/publisher' } });
    const ready = new Promise((r) => pub.once('log', r));
    const stats = await new Promise<PublisherStats>((r) => pub.once('stats', r));
    await ready;
    expect(stats).toMatchObject({ stream: 'main', codec: 'opus', target: '127.0.0.1:27100', runs: 1 });
    await pub.stop();
    expect(pub.state).toBe('stopped');
    const s = pub.stats();
    expect(s.totals.epochs).toBe(1000);
    expect(s.last_report?.stopped_by_signal).toBe(true);
    const [argv] = await runs();
    expect(argv).toEqual([
      'send', '--target', '127.0.0.1:27100', '--duration-seconds', '86400', '--payload', 'opus', '--epoch-samples', '480',
      '--channels', '2', '--group-id', '0', '--opus-bitrate', '128000', '--signal', 'sine',
    ]);
  }, 10_000);

  it('restarts a crashing sender with backoff and reports the stderr lines', async () => {
    process.env.FAKE_SENDER_MODE = 'crash';
    const { fetch } = api([session()]);
    const pub = await publish('https://a.test', 't', { source: 'synthetic', sender: FAKE, fetch, backoff: { initialMs: 10, maxRestarts: 2 } });
    const logs: string[] = [];
    pub.on('log', (l) => logs.push(l));
    const err = await new Promise<Error>((r) => pub.once('error', r));
    expect(err.message).toMatch(/exited 2 times/);
    await pub.closed;
    expect(pub.state).toBe('failed');
    expect(await runs()).toHaveLength(3);
    expect(logs).toContain('fake sender crash');
  }, 10_000);

  it('stops after durationS when the sender ends cleanly', async () => {
    process.env.FAKE_SENDER_MODE = 'report';
    const { fetch } = api([session()]);
    const pub = await publish('https://a.test', 't', { source: 'synthetic', sender: FAKE, fetch, durationS: 5 });
    await pub.closed;
    expect(pub.state).toBe('stopped');
    const [argv] = await runs();
    expect(argv?.[argv.indexOf('--duration-seconds') + 1]).toBe('5');
  });

  it('fails early without a sender binary and on API errors', async () => {
    await expect(publish('https://a.test', 't', { source: 'synthetic', sender: join(dir, 'nope') })).rejects.toThrow(/not found/);
    const fetch = async () => new Response(JSON.stringify({ error: { code: 'forbidden', message: 'token cannot publish' } }), { status: 403 });
    await expect(publish('https://a.test', 't', { source: 'synthetic', sender: FAKE, fetch })).rejects.toMatchObject({ code: 'forbidden', status: 403 });
  });

  it('sends a WAV file as S24LE and removes the temp file on stop', async () => {
    process.env.FAKE_SENDER_MODE = 'run';
    const wavPath = join(dir, 'a.wav');
    const data = Buffer.alloc(48 * 2 * 2);
    const fmt = Buffer.from([1, 0, 2, 0, 0x80, 0xbb, 0, 0, 0, 0xee, 2, 0, 4, 0, 16, 0]);
    const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
    const body = Buffer.concat([Buffer.from('WAVEfmt '), u32(16), fmt, Buffer.from('data'), u32(data.length), data]);
    await writeFile(wavPath, Buffer.concat([Buffer.from('RIFF'), u32(body.length), body]));
    const { fetch } = api([session()]);
    const pub = await publish('https://a.test', 't', { source: 'file', path: wavPath, sender: FAKE, fetch });
    await new Promise((r) => pub.once('log', r));
    await pub.stop();
    const [argv] = await runs();
    const pcm = argv?.[argv.indexOf('--pcm-s24le-file') + 1] ?? '';
    expect(pcm).toMatch(/source\.s24le$/);
    await expect(readFile(pcm)).rejects.toThrow();
  }, 10_000);
});

describe('review fixes', () => {
  it('restartNow restarts the sender even when it exits 0 and clean exits would otherwise stop', async () => {
    process.env.FAKE_SENDER_MODE = 'run';
    const sup = new SenderSupervisor({ binary: process.execPath, args: () => [FAKE, 'send'], restartOnSuccess: false });
    // The fake prints "fake sender run" on stderr once its SIGTERM handler is in: wait for that, not a fixed
    // sleep (a loaded box can take longer than any sleep to start node, and a SIGTERM before the handler kills it).
    const ready = () => new Promise<void>((r) => { const on = (l: string) => { if (l === 'fake sender run') { sup.off('log', on); r(); } }; sup.on('log', on); });
    let first = ready();
    sup.start();
    await first;
    const second = ready();
    let stopped = false;
    sup.once('stopped', () => (stopped = true));
    await sup.restartNow();
    await second;
    expect(stopped).toBe(false);
    expect(sup.restarts).toBe(1);
    first = new Promise<void>((r) => sup.once('stopped', () => r()));
    await sup.stop();
    await first;
    expect(await runs()).toHaveLength(2);
  }, 10_000);

  it('a failure with no error listener goes to log instead of throwing', async () => {
    process.env.FAKE_SENDER_MODE = 'crash';
    const { fetch } = api([session()]);
    const pub = await publish('https://a.test', 't', { source: 'synthetic', sender: FAKE, fetch, backoff: { initialMs: 10, maxRestarts: 0 } });
    const logs: string[] = [];
    pub.on('log', (l) => logs.push(l));
    await pub.closed;
    expect(pub.state).toBe('failed');
    expect(logs.some((l) => /exited 0 times|exited/.test(l))).toBe(true);
  }, 10_000);

  it('renews the admission halfway to expiry, never sooner than 10 s', () => {
    const now = 1_000_000;
    expect(renewDelayMs(now + 12 * 3600_000, now)).toBe(6 * 3600_000);
    expect(renewDelayMs(now + 45 * 60_000, now)).toBe(22.5 * 60_000);
    expect(renewDelayMs(now + 5_000, now)).toBe(10_000);
  });
});

describe('sources', () => {
  it('reads raw S24LE from stdin and checks whole frames', async () => {
    const ok = await prepareSource({ source: 'stdin', channels: 2, stdin: Readable.from([Buffer.alloc(6 * 10)]) });
    expect(ok.source.kind).toBe('pcm-s24le');
    await ok.cleanup();
    await expect(prepareSource({ source: 'stdin', channels: 2, stdin: Readable.from([Buffer.alloc(7)]) })).rejects.toThrow(/whole/);
    await expect(prepareSource({ source: 'file', path: join(dir, 'x.mp3'), channels: 2 })).rejects.toThrow(/ffmpeg/);
    await expect(prepareSource({ source: 'file', channels: 2 })).rejects.toThrow(/needs a path/);
  });
});

describe('supervisor and report', () => {
  it('backs off exponentially to a cap', () => {
    expect([1, 2, 3, 4, 10].map((a) => backoffDelay(a, { initialMs: 100, maxMs: 500 }))).toEqual([100, 200, 400, 500, 500]);
  });

  it('parses the sender report and ignores other output', () => {
    expect(parseSenderReport('{"schema":"needletail.aep1-48k-probe.send.v3","epochs":1,"source_datagrams":1,"repair_datagrams":0,"wire_bytes":9,"elapsed_ms":1}')?.epochs).toBe(1);
    expect(parseSenderReport('Error: bind failed')).toBeNull();
    expect(parseSenderReport('{"schema":"other"}')).toBeNull();
  });

  it('reports a missing binary as fatal', async () => {
    const sup = new SenderSupervisor({ binary: join(dir, 'missing'), args: () => [] });
    const err = await new Promise<Error>((r) => {
      sup.on('fatal', r);
      sup.start();
    });
    expect(err.message).toMatch(/not found/);
  });
});
