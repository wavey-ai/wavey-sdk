// Serve the demo (and dist/) on http://127.0.0.1:5174. With --mock it also
// plays a Wavey API and a Needletail edge on the same origin: a 1 ms-part
// opaque SoundKit PCM stream (440 Hz) with LL-HLS playlists, blocking
// reloads and tail batches, so the browser test runs without a lab.
//
//   node scripts/serve-demo.mjs [--mock] [--port 5174]
//   open http://127.0.0.1:5174/demo/?url=http://127.0.0.1:5174&token=mock&autoplay=1

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const mock = args.includes('--mock');
const port = Number(args[args.indexOf('--port') + 1]) || 5174;
const TYPES = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript', '.js': 'text/javascript', '.map': 'application/json', '.css': 'text/css', '.wasm': 'application/wasm' };

const t0 = Date.now();
const PART_MS = 1;
const FRAMES = 48;
const beacons = [];
const head = () => Math.floor((Date.now() - t0) / PART_MS) - 1;
const waitFor = (seq) =>
  new Promise((resolve) => {
    const tick = () => (head() >= seq ? resolve() : setTimeout(tick, 1));
    tick();
  });

function soundKitPcm(seq) {
  const payload = Buffer.alloc(FRAMES * 2 * 3);
  for (let f = 0; f < FRAMES; f += 1) {
    const n = seq * FRAMES + f;
    let v = Math.round(Math.sin((2 * Math.PI * 440 * n) / 48000) * 0.2 * 0x7fffff);
    if (v < 0) v += 0x1000000;
    for (let c = 0; c < 2; c += 1) payload.writeUIntLE(v, (f * 2 + c) * 3, 3);
  }
  const header = Buffer.alloc(16);
  const word = ((0x2b << 26) | (2 << 24) | ((1 << 2) << 16) | (0 << 12) | (6 << 8) | (1 << 3) | 3) >>> 0;
  header.writeUInt32BE(word, 0);
  header.writeUInt32BE(((payload.length << 16) | FRAMES) >>> 0, 4);
  header.writeBigUInt64BE(BigInt(seq * FRAMES), 8);
  return Buffer.concat([header, payload]);
}

function playlist() {
  const last = head();
  const first = Math.max(0, last - 199);
  const lines = ['#EXTM3U', '#EXT-X-VERSION:10', '#EXT-X-TARGETDURATION:1', `#EXT-X-MEDIA-SEQUENCE:${Math.floor(first / 1000)}`,
    '#EXT-X-PART-INF:PART-TARGET=0.001', '#EXT-X-SERVER-CONTROL:CAN-BLOCK-RELOAD=YES,PART-HOLD-BACK=0.003,HOLD-BACK=3.000',
    `#EXT-X-PROGRAM-DATE-TIME:${new Date(t0 + first * PART_MS).toISOString()}`];
  for (let s = first; s <= last; s += 1) {
    lines.push(`#EXT-X-PART:DURATION=0.001,URI="part${s}.bin"`);
    if ((s + 1) % 1000 === 0) lines.push(`#EXTINF:${((s + 1 - Math.max(first, s - 999)) / 1000).toFixed(3)},`, `seg${Math.floor(s / 1000)}.bin`);
  }
  lines.push(`#EXT-X-PRELOAD-HINT:TYPE=PART,URI="part${last + 1}.bin"`);
  return lines.join('\n') + '\n';
}

async function body(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

async function handleMock(req, res, url, origin) {
  const send = (status, data, type = 'application/json', headers = {}) => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', ...headers });
    res.end(typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data));
  };
  if (url.pathname === '/v1/listen' && req.method === 'POST') {
    await body(req);
    return send(200, {
      session_id: 'ses_mock', stats_key: 'sk_mock', stats_interval_s: 5, ttl_s: 3600, server_time_ms: Date.now(),
      stats_url: `${origin}/v1/listen/stats`,
      stream: { id: 'str_mock', name: 'main', codec: 'pcm', frame_us: 1000, bitrate: 2304000, channels: 2, sample_rate: 48000 },
      edges: [{ node: 'mock-edge-1', region: 'local', site: 'localhost', distance_km: 0, load: 0, lanes: { hls: { url: `${origin}/live/3001/stream.m3u8` } } }],
    });
  }
  if (url.pathname === '/v1/listen/stats' && req.method === 'POST') {
    const text = await body(req);
    try {
      beacons.push(JSON.parse(text));
    } catch {
      return send(400, { error: { code: 'invalid_body', message: 'not JSON' } });
    }
    return send(200, { ok: true });
  }
  if (url.pathname === '/mock/beacons') return send(200, beacons);
  if (url.pathname === '/live/3001/stream.m3u8') {
    const msn = url.searchParams.get('_HLS_msn');
    if (msn !== null) await waitFor(Number(msn) * 1000 + Number(url.searchParams.get('_HLS_part') ?? 0));
    return send(200, playlist(), 'application/vnd.apple.mpegurl');
  }
  if (url.pathname === '/live/3001/tail') {
    const after = Number(url.searchParams.get('after'));
    const parts = Number(url.searchParams.get('parts') || 1);
    const start = Math.max(after + 1, head() - 3000);
    await waitFor(start + parts - 1);
    const data = Buffer.concat(Array.from({ length: parts }, (_, i) => soundKitPcm(start + i)));
    return send(200, data, 'application/octet-stream', { 'x-sequence-start': String(start), 'x-sequence-end': String(start + parts - 1) });
  }
  const part = /^\/live\/3001\/part(\d+)\.bin$/.exec(url.pathname);
  if (part) {
    await waitFor(Number(part[1]));
    return send(200, soundKitPcm(Number(part[1])), 'application/octet-stream');
  }
  return false;
}

const server = http.createServer(async (req, res) => {
  const origin = `http://${req.headers.host}`;
  const url = new URL(req.url ?? '/', origin);
  try {
    if (mock && (url.pathname.startsWith('/v1/') || url.pathname.startsWith('/live/') || url.pathname.startsWith('/mock/'))) {
      if ((await handleMock(req, res, url, origin)) !== false) return;
    }
    let file = path.normalize(path.join(root, decodeURIComponent(url.pathname)));
    if (file !== root && !file.startsWith(root + path.sep)) throw Object.assign(new Error('outside'), { code: 'ENOENT' });
    if (url.pathname.endsWith('/')) file = path.join(file, 'index.html');
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found\n');
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`demo: http://127.0.0.1:${port}/demo/${mock ? `?url=http://127.0.0.1:${port}&token=mock` : ''}`);
});
