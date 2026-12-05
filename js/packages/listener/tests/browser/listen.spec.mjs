// Headless browser check of @wavey/listener (Playwright, Chromium).
//
// Without WAVEY_URL it runs against the same-origin mock API and edge in
// scripts/serve-demo.mjs (1 ms SoundKit PCM parts over LL-HLS tail batches).
// With WAVEY_URL and WAVEY_TOKEN it listens to a real Wavey stream.
//
//   npm run build -w @wavey/listener
//   node sdks/listener/tests/browser/listen.spec.mjs                 # mock
//   WAVEY_URL=https://api.wavey.io WAVEY_TOKEN=... node sdks/listener/tests/browser/listen.spec.mjs
//
// Environment:
//   WAVEY_URL, WAVEY_TOKEN   real API and access token (listen grant)
//   WAVEY_LANE               auto (default), hls or webtransport
//   DURATION_S               seconds to listen after audio starts (default 12; beacons every 5 s)
//   DEMO_PORT                port for the demo server (default 5174)
//   CHROME_BINARY            a Chrome/Chromium to use instead of Playwright's
//   EXTRA_CHROME_ARGS        e.g. --ignore-certificate-errors-spki-list=<lab CA SPKI hash>
//
// It does not download browsers. If Playwright's Chromium is missing, run
// `npx playwright install chromium` first (or set CHROME_BINARY).
//
// Asserts: the listener reaches 'playing'; audio units are decoded and parts
// received; at least one stats beacon is posted while playing and a final
// one (ended) on stop; no decode errors. Prints a JSON summary.

import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '../..');
const port = Number(process.env.DEMO_PORT || 5174);
const mock = !process.env.WAVEY_URL;
const apiUrl = process.env.WAVEY_URL || `http://127.0.0.1:${port}`;
const token = process.env.WAVEY_TOKEN || (mock ? 'mock' : '');
const lane = process.env.WAVEY_LANE || 'auto';
const durationS = Number(process.env.DURATION_S || 12);
if (!token) {
  console.error('WAVEY_TOKEN is required with WAVEY_URL');
  process.exit(2);
}

// The demo server is a child: it must not outlive this script (or hold its stdout).
const server = spawn(process.execPath, [path.join(pkg, 'scripts/serve-demo.mjs'), ...(mock ? ['--mock'] : []), '--port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
server.stderr.on('data', (d) => process.stderr.write(`[demo server] ${d}`));
const killServer = () => {
  if (server.exitCode === null) server.kill();
};
process.on('exit', killServer);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(130));
await new Promise((resolve, reject) => {
  server.stdout.once('data', resolve);
  server.once('exit', (code) => reject(new Error(`demo server exited (${code})`)));
});

const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
};

const summary = { mode: mock ? 'mock' : 'live', api: apiUrl, lane };
let browser;
try {
  browser = await chromium.launch({
    ...(process.env.CHROME_BINARY ? { executablePath: process.env.CHROME_BINARY } : {}),
    args: ['--autoplay-policy=no-user-gesture-required', ...(process.env.EXTRA_CHROME_ARGS ? process.env.EXTRA_CHROME_ARGS.split(' ') : [])],
  });
  const page = await browser.newPage();
  const beacons = [];
  page.on('request', (req) => {
    if (req.method() === 'POST' && new URL(req.url()).pathname.endsWith('/v1/listen/stats')) {
      let body;
      try {
        body = JSON.parse(req.postData() || '{}');
      } catch {
        body = {};
      }
      beacons.push({ at: Date.now(), samples: body.samples?.length ?? 0, ended: body.ended === true });
    }
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error(`[page] ${msg.text()}`);
  });
  const demo = `http://127.0.0.1:${port}/demo/?url=${encodeURIComponent(apiUrl)}&token=${encodeURIComponent(token)}&lane=${lane}${process.env.WAVEY_REGION ? `&region=${encodeURIComponent(process.env.WAVEY_REGION)}` : ''}&autoplay=1${process.env.WAVEY_OPTS ? `&opts=${encodeURIComponent(process.env.WAVEY_OPTS)}` : ''}`;
  await page.goto(demo);
  await page.waitForFunction(() => window.__wavey?.states.includes('playing') || window.__wavey?.errors.length > 0, null, { timeout: 20_000 });
  const startErrors = await page.evaluate(() => window.__wavey.errors);
  check(startErrors.length === 0, `errors while starting: ${JSON.stringify(startErrors)}`);

  // Sample the page's stats once a second (latency p50/p95 over the run, buffer and target dynamics).
  const series = [];
  const until = Date.now() + durationS * 1000;
  while (Date.now() < until) {
    await page.waitForTimeout(1000);
    const st = await page.evaluate(() => window.__wavey.stats);
    if (st) series.push({ t: Date.now(), latency_ms: st.latency_ms, buffer_ms: st.buffer_ms, target_ms: st.target_ms, underruns: st.underruns, lost_parts: st.lost_parts, received_parts: st.received_parts });
  }
  const pct = (xs, q) => {
    const v = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b);
    return v.length ? v[Math.min(v.length - 1, Math.floor(q * v.length))] : null;
  };
  const lat = series.slice(Math.min(5, series.length - 1)).map((x) => x.latency_ms);
  summary.latency_p50_ms = pct(lat, 0.5);
  summary.latency_p95_ms = pct(lat, 0.95);
  summary.series = series;
  const playing = await page.evaluate(() => ({ stats: window.__wavey.stats, states: window.__wavey.states, errors: window.__wavey.errors }));
  const s = playing.stats || {};
  summary.states = playing.states;
  summary.timeline = await page.evaluate(() => window.__wavey.timeline);
  summary.events = await page.evaluate(() => window.__wavey.events);
  summary.opts = process.env.WAVEY_OPTS || '';
  summary.stats = s;
  check(s.decoded_units > 100, `decoded_units ${s.decoded_units} (want > 100)`);
  check(s.received_parts > 100, `received_parts ${s.received_parts} (want > 100)`);
  check(s.failed_units === 0, `failed_units ${s.failed_units}`);
  check(typeof s.first_audio_ms === 'number', 'no first_audio_ms');
  check(typeof s.latency_ms === 'number', 'no latency_ms');
  check(beacons.filter((b) => !b.ended && b.samples > 0).length >= 1, `beacons while playing: ${beacons.length}`);

  await page.click('#stop');
  await page.waitForTimeout(500);
  check(beacons.some((b) => b.ended), 'no final (ended) beacon after stop');
  summary.beacons = beacons.length;
  if (mock) {
    const server = await (await fetch(`http://127.0.0.1:${port}/mock/beacons`)).json();
    summary.beacons_received_by_mock = server.length;
    check(server.length >= 1 && server.every((b) => b.session_id === 'ses_mock' && b.stats_key === 'sk_mock'), 'mock API did not receive well-formed beacons');
  }
} catch (error) {
  const text = String(error?.message || error);
  failures.push(
    /error while loading shared libraries/.test(text)
      ? `Chromium cannot start on this host (missing system libraries, e.g. nss/nspr): ${text.split('\n')[0]}. Run it where Playwright's Chromium runs, or set CHROME_BINARY.`
      : String(error?.stack || error),
  );
} finally {
  await browser?.close().catch(() => undefined);
  killServer();
}

summary.ok = failures.length === 0;
summary.failures = failures;
console.log(JSON.stringify(summary, null, 2));
process.exit(failures.length ? 1 : 0);
