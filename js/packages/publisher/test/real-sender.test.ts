// Runs the cloud kit's real sender for one second at a closed local UDP
// port, when the binary is built, to check that the arguments Wavey builds
// are accepted and the report parses. Skipped when the binary is absent.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SENDER, SENDER_ENV, parseSenderReport, senderArgs } from '../src';

const binary = process.env[SENDER_ENV] ?? DEFAULT_SENDER;

describe.skipIf(!existsSync(binary))('real aep1-48k-probe send', () => {
  it('accepts a 1 ms Opus Custom plan and reports', async () => {
    const args = senderArgs({
      target: { host: '127.0.0.1', port: 27199 },
      payload: 'opus',
      epochSamples: 48,
      opusBitrate: 256000,
      channels: 2,
      groupId: 30001,
      durationS: 1,
      source: { kind: 'synthetic', signal: 'sine' },
    });
    const { stdout } = await promisify(execFile)(binary, args, { timeout: 20_000 });
    const report = parseSenderReport(stdout);
    expect(report).toMatchObject({ payload: 'opus', epoch_samples: 48, group_id: 30001, epochs: 1000 });
  }, 30_000);
});
