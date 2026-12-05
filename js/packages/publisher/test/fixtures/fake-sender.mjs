#!/usr/bin/env node
// Stands in for `aep1-48k-probe send` in tests. Behaviour by FAKE_SENDER_MODE:
//   report  print a send report and exit 0 at once
//   crash   print a line on stderr and exit 3
//   run     run until SIGTERM, then print a report (stopped_by_signal) and exit 0
// Appends its argv (JSON, one line per run) to FAKE_SENDER_LOG.
import { appendFileSync } from 'node:fs';

const args = process.argv.slice(2);
if (process.env.FAKE_SENDER_LOG) appendFileSync(process.env.FAKE_SENDER_LOG, JSON.stringify(args) + '\n');
const mode = process.env.FAKE_SENDER_MODE ?? 'report';
const report = (stopped) =>
  JSON.stringify(
    {
      schema: 'needletail.aep1-48k-probe.send.v3',
      payload: args[args.indexOf('--payload') + 1],
      session_id: 1,
      group_id: Number(args[args.indexOf('--group-id') + 1]),
      channels: 2,
      epoch_samples: Number(args[args.indexOf('--epoch-samples') + 1]),
      epochs: 1000,
      source_datagrams: 1000,
      repair_datagrams: 120,
      wire_bytes: 500000,
      elapsed_ms: 1000,
      stopped_by_signal: stopped,
      send_lateness_ms: { count: 1000, sample_count: 1000, min: 0, p50: 0.01, p95: 0.02, p99: 0.05, max: 0.3 },
    },
    null,
    2,
  );
if (mode === 'report') {
  process.stderr.write(`fake sender ${mode}\n`);
  console.log(report(false));
} else if (mode === 'crash') {
  process.stderr.write(`fake sender ${mode}\n`, () => process.exit(3));
} else {
  process.on('SIGTERM', () => {
    console.log(report(true));
    process.exit(0);
  });
  setInterval(() => {}, 1000);
  process.stderr.write(`fake sender ${mode}\n`);
}
