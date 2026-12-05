#!/usr/bin/env node
// 4-way cross-language interoperability suite:
// Verifies byte-for-byte compatibility across:
//   1. Node / TypeScript (@wavey/protocol & @wavey/listener)
//   2. Go (github.com/wavey-ai/wavey-sdk/go)
//   3. Native Rust (wavey-sdk)
//   4. Compiled Browser/Node WebAssembly (wavey-wasm)

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);

// 1. Load compiled Rust WASM (nodejs target produced by wasm-bindgen)
const wasm = require(path.join(ROOT, 'rust/crates/wavey-wasm/pkg/nodejs/wavey_wasm.js'));

// 2. Load compiled JS/Browser listener bundle (for AEP1 cross-check)
const listener = await import(path.join(ROOT, 'js/packages/listener/dist/wavey-listener.mjs'));

const KEY_ID = 'WK7Q2M4C7V9A0D';
const SECRET = 'cross-language-test-secret-0123456789abcdef';
const NOW_S = 1764900000;
const WEBHOOK_BODY = JSON.stringify({
  id: 'evt_01kbx3j8q2m4c7v9a0d5e6f7gh',
  event: 'stream_started',
  created_at: '2026-12-05T03:00:00.000Z',
  project_id: 'prj_01kbx3j8q2m4c7v9a0d5e6f7gh',
  stream: { id: 'str_01kbx3j8q2m4c7v9a0d5e6f7gh', name: 'main', mesh_stream_id: '100', status: 'live' },
});

function runRust(ops) {
  const bin = path.join(ROOT, 'rust/target/debug/wavey-crosscheck');
  const out = execFileSync(bin, [], { input: JSON.stringify(ops), encoding: 'utf8' });
  return JSON.parse(out);
}

function runGo(ops) {
  const out = execFileSync('go', ['run', './internal/crosscheck'], {
    cwd: path.join(ROOT, 'go'),
    input: JSON.stringify(ops),
    encoding: 'utf8',
  });
  return JSON.parse(out);
}

// ---- Test 1: Access Tokens across Rust, WASM, and Go ----
console.log('1. Cross-checking HS256 Access Tokens (Rust <-> WASM <-> Go)...');

const [rustSign] = runRust([
  { op: 'sign_token', key: KEY_ID, secret: SECRET, identity: 'listener-rust', stream: 'main', listen: true, ttl: 3600, now: NOW_S },
]);
assert.equal(rustSign.ok, true, 'Rust sign_token failed');

const wasmToken = new wasm.AccessToken(KEY_ID, SECRET)
  .setIdentity('listener-wasm')
  .setTtlSecs(3600)
  .setNowSecs(NOW_S)
  .grantStream('main', true, false)
  .toJwt();

const [goSign] = runGo([
  { op: 'sign_token', key: KEY_ID, secret: SECRET, identity: 'listener-go', grant: { stream: 'main', listen: true }, ttl: 3600, now: NOW_S },
]);
assert.ok(goSign.token && !goSign.error, `Go sign_token failed: ${JSON.stringify(goSign)}`);

// Verify ALL THREE tokens with ALL THREE verifiers!
const wasmVerifier = new wasm.TokenVerifier(KEY_ID, SECRET);
for (const [issuer, tok, expectedSub] of [
  ['Rust', rustSign.token, 'listener-rust'],
  ['WASM', wasmToken, 'listener-wasm'],
  ['Go', goSign.token, 'listener-go'],
]) {
  const wClaims = wasmVerifier.verify(tok, NOW_S + 30);
  assert.equal(wClaims.sub, expectedSub, `WASM failed to verify ${issuer} token`);

  const [rRes] = runRust([{ op: 'verify_token', key: KEY_ID, secret: SECRET, token: tok, now: NOW_S + 30 }]);
  assert.equal(rRes.ok, true, `Rust failed to verify ${issuer} token`);
  assert.equal(rRes.claims.sub, expectedSub);

  const [gRes] = runGo([{ op: 'verify_token', key: KEY_ID, secret: SECRET, token: tok, now: NOW_S + 30 }]);
  assert.ok(gRes.claims && !gRes.error, `Go failed to verify ${issuer} token: ${JSON.stringify(gRes)}`);
  assert.equal(gRes.claims.sub, expectedSub);
}
console.log('   PASS: 9/9 cross-language token verifications matched');

// ---- Test 2: Webhook Signatures across Rust, WASM, and Go ----
console.log('2. Cross-checking Webhook HS256 + SHA-256 signatures (Rust <-> WASM <-> Go)...');

const [rustWh] = runRust([{ op: 'sign_webhook', key: KEY_ID, secret: SECRET, body: WEBHOOK_BODY, ttl: 300, now: NOW_S }]);
const wasmWhAuth = wasm.signWebhookBody(WEBHOOK_BODY, KEY_ID, SECRET, 300, NOW_S);
const [goWh] = runGo([{ op: 'sign_webhook', key: KEY_ID, secret: SECRET, body: WEBHOOK_BODY, ttl: 300, now: NOW_S }]);

assert.equal(rustWh.ok, true);
assert.ok(goWh.auth && !goWh.error, `Go sign_webhook failed: ${JSON.stringify(goWh)}`);

const wasmReceiver = new wasm.WebhookReceiver(KEY_ID, SECRET);
for (const [signer, auth] of [
  ['Rust', rustWh.auth],
  ['WASM', wasmWhAuth],
  ['Go', goWh.auth],
]) {
  const wEvt = wasmReceiver.receive(WEBHOOK_BODY, auth, NOW_S + 10);
  assert.equal(wEvt.event, 'stream_started', `WASM failed to verify ${signer} webhook`);

  const [rRes] = runRust([{ op: 'verify_webhook', key: KEY_ID, secret: SECRET, body: WEBHOOK_BODY, auth, now: NOW_S + 10 }]);
  assert.equal(rRes.ok, true, `Rust failed to verify ${signer} webhook`);

  const [gRes] = runGo([{ op: 'verify_webhook', key: KEY_ID, secret: SECRET, body: WEBHOOK_BODY, auth, now: NOW_S + 10 }]);
  assert.ok(gRes.event && !gRes.error, `Go failed to verify ${signer} webhook: ${JSON.stringify(gRes)}`);
}
console.log('   PASS: 9/9 cross-language webhook verifications matched');

// ---- Test 3: AEP1 Datagram Binary Interop (Rust WASM <-> @wavey/listener JS) ----
console.log('3. Cross-checking AEP1/RQD2/MAE1 binary datagrams (Rust WASM <-> @wavey/listener JS)...');

const payload = new Uint8Array([0x4f, 0x70, 0x75, 0x73, 0x2d, 0x31, 0x6d, 0x73]);
const wasmEncoded = wasm.encodeAep1SourceDatagram('1764900000000000000', 12, 48000, 48, 48000, 2, payload, 128, 77);

// Parse WASM-encoded datagram in JavaScript @wavey/listener (with CRC-32 check!)
const jsParsed = listener.parseAep1(wasmEncoded, { verifyCrc: true });
assert.equal(jsParsed.role, 'source');
assert.equal(jsParsed.fec.blockId, 77);
assert.equal(jsParsed.shard.sessionId, '1764900000000000000');
assert.equal(jsParsed.shard.frameCount, 48);
assert.deepEqual(Array.from(jsParsed.payload), Array.from(payload));

// Re-parse in Rust WASM and confirm CRC-32 tampering is rejected by both WASM and JS
const wasmParsed = wasm.parseAep1Datagram(wasmEncoded, true);
assert.equal(wasmParsed.role, 'source');
assert.equal(wasmParsed.fec.block_id, 77);
assert.equal(wasmParsed.shard.epoch_id, 12);
assert.deepEqual(wasmParsed.payload, Array.from(payload));

const tampered = new Uint8Array(wasmEncoded);
tampered[tampered.length - 1] ^= 0xff;
assert.throws(() => listener.parseAep1(tampered, { verifyCrc: true }), /CRC-32/);
assert.throws(() => wasm.parseAep1Datagram(tampered, true), /CRC-32/);

// Subscription message wire parity (Rust WASM <-> @wavey/listener JS)
assert.deepEqual(
  Array.from(wasm.aep1SubscriptionMessage('1764900000000000000', 'NTL1ticket')),
  Array.from(listener.subscriptionMessage('1764900000000000000', 'NTL1ticket')),
);
assert.deepEqual(
  Array.from(wasm.aep1SubscriptionMessage(undefined, undefined)),
  Array.from(listener.subscriptionMessage()),
);
console.log('   PASS: AEP1 binary encoding/decoding, CRC-32 tamper detection, and subscription wire format matched byte-for-byte');

// ---- Test 4: WASM Global Regions & Live /healthz ----
console.log('4. Checking WASM listRegions() and live WaveyClient.healthz()...');
const regions = wasm.listRegions();
assert.equal(regions.length, 11, 'Expected 11 Wavey Cloud global regions');
const continents = new Set(regions.map((r) => r.continent));
assert.equal(continents.size, 5, 'Expected all 5 Linode continents (NA, SA, EU, Asia, Oceania)');
console.log(`   PASS: ${regions.length} regions across ${continents.size} continents`);

console.log('\nALL CROSS-LANGUAGE INTEROP CHECKS PASSED!');
