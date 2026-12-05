import { describe, expect, it } from 'vitest';
import type { PublishResponse } from '@wavey/protocol';
import { buildSenderPlan, epochProblem, groupIdFor, senderArgs, type SenderPlan } from '../src';

const base: SenderPlan = {
  target: { host: '203.0.113.10', port: 27100 },
  payload: 'opus',
  epochSamples: 48,
  opusBitrate: 256000,
  channels: 2,
  groupId: 30123,
  durationS: 86400,
  source: { kind: 'synthetic', signal: 'decorrelated' },
};

function session(over: Partial<PublishResponse> = {}): PublishResponse {
  return {
    stream: { id: 'str_1', name: 'main', codec: 'opus-custom', frame_us: 1000, bitrate: 256000, channels: 2, sample_rate: 48000 },
    mesh_stream_id: '3124',
    ingest: [
      { host: '198.51.100.2', port: 27100, proto: 'aep1-udp', role: 'standby', region: 'gb-lon' },
      { host: '203.0.113.10', port: 27100, proto: 'aep1-udp', role: 'primary', region: 'us-east' },
    ],
    epoch_samples: 48,
    codec: 'opus-custom',
    admitted: '192.0.2.1',
    ready: true,
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    ...over,
  };
}

describe('senderArgs', () => {
  it('builds the aep1-48k-probe send command for 1 ms Opus Custom', () => {
    expect(senderArgs(base)).toEqual([
      'send', '--target', '203.0.113.10:27100', '--duration-seconds', '86400', '--payload', 'opus',
      '--epoch-samples', '48', '--channels', '2', '--group-id', '30123', '--opus-bitrate', '256000',
      '--signal', 'decorrelated',
    ]);
  });

  it('uses a PCM file, repair settings, a session id and brackets IPv6', () => {
    const args = senderArgs({
      ...base,
      payload: 'flac',
      opusBitrate: undefined,
      target: { host: '2001:db8::1', port: 27100 },
      source: { kind: 'pcm-s24le', path: '/tmp/a.s24le' },
      repairPercent: 20,
      minRepairSymbols: 2,
      sessionId: 1764000000000000000n,
    });
    expect(args).toContain('[2001:db8::1]:27100');
    expect(args.join(' ')).toContain('--pcm-s24le-file /tmp/a.s24le --repair-percent 20 --min-repair-symbols 2 --session-id 1764000000000000000');
    expect(args).not.toContain('--opus-bitrate');
  });

  it('defaults the opus bitrate to the sender default and checks ranges', () => {
    expect(senderArgs({ ...base, opusBitrate: undefined })).toContain('320000');
    expect(() => senderArgs({ ...base, opusBitrate: 1000 })).toThrow(/bitrate/);
    expect(() => senderArgs({ ...base, payload: 'pcm', opusBitrate: 128000 })).toThrow(/opus only/);
    expect(() => senderArgs({ ...base, groupId: 70000 })).toThrow(/group id/);
    expect(() => senderArgs({ ...base, target: { host: 'h', port: 0 } })).toThrow(/port/);
  });
});

describe('epoch sizes', () => {
  it('match what the sender accepts per codec', () => {
    expect(epochProblem('opus-custom', 48)).toBeNull();
    expect(epochProblem('opus-custom', 120)).toMatch(/48, 64, 72/);
    expect(epochProblem('opus', 480)).toBeNull();
    expect(epochProblem('opus', 48)).toMatch(/120/);
    expect(epochProblem('flac', 32)).toBeNull();
    expect(epochProblem('flac', 16)).toMatch(/32/);
    expect(epochProblem('pcm', 12)).toBeNull();
    expect(epochProblem('pcm', 48001)).toMatch(/48000/);
  });
});

describe('buildSenderPlan', () => {
  it('takes the primary ingest, the stream settings and the group from the mesh id', () => {
    const plan = buildSenderPlan(session(), {}, { kind: 'synthetic', signal: 'sine' }, 60);
    expect(plan).toMatchObject({ target: { host: '203.0.113.10', port: 27100 }, payload: 'opus', epochSamples: 48, opusBitrate: 256000, groupId: 123, channels: 2 });
  });

  it('lets options override frame and bitrate, and refuses a codec mismatch', () => {
    const plan = buildSenderPlan(session(), { frameSamples: 64, bitrate: 320000 }, { kind: 'synthetic', signal: 'sine' }, 60);
    expect(plan.epochSamples).toBe(64);
    expect(plan.opusBitrate).toBe(320000);
    expect(() => buildSenderPlan(session(), { codec: 'flac' }, { kind: 'synthetic', signal: 'sine' }, 60)).toThrow(/is opus-custom/);
    expect(() => buildSenderPlan(session(), { frameSamples: 480 }, { kind: 'synthetic', signal: 'sine' }, 60)).toThrow(/opus-custom takes/);
  });

  it('maps flac and pcm, and refuses a bitrate for them', () => {
    const flac = session({ codec: 'flac', mesh_stream_id: '2124', epoch_samples: 480, stream: { ...session().stream, codec: 'flac', bitrate: 0 } });
    const plan = buildSenderPlan(flac, {}, { kind: 'synthetic', signal: 'sine' }, 60);
    expect(plan).toMatchObject({ payload: 'flac', epochSamples: 480, groupId: 123 });
    const pcm = session({ codec: 'pcm', mesh_stream_id: '4003', epoch_samples: 480, stream: { ...session().stream, codec: 'pcm', bitrate: 0 } });
    expect(buildSenderPlan(pcm, {}, { kind: 'synthetic', signal: 'sine' }, 60)).toMatchObject({ payload: 'pcm', groupId: 2 });
    expect(() => buildSenderPlan(session({ mesh_stream_id: '2124' }), {}, { kind: 'synthetic', signal: 'sine' }, 60)).toThrow(/groupId/);
    expect(plan.opusBitrate).toBeUndefined();
    expect(() => buildSenderPlan(flac, { bitrate: 1 }, { kind: 'synthetic', signal: 'sine' }, 60)).toThrow(/opus only/);
  });

  it('derives the AEP1 group from the mesh id and codec (2001 + offset + group)', () => {
    expect(groupIdFor('3001', 'opus-custom')).toBe(0);
    expect(groupIdFor('3002', 'opus')).toBe(1);
    expect(groupIdFor('2001', 'flac')).toBe(0);
    expect(groupIdFor('4003', 'pcm')).toBe(2);
    expect(groupIdFor('abc', 'opus', 5)).toBe(5);
    expect(() => groupIdFor('2001', 'opus')).toThrow(/groupId/);
    expect(() => groupIdFor('flac0', 'flac')).toThrow(/groupId/);
  });
});
