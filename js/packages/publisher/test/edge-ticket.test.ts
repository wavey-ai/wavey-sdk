import { describe, expect, it } from 'vitest';
import type { PublishResponse } from '@wavey/protocol';
import { buildSenderPlan } from '../src/plan';
import { senderArgs } from '../src/sender-args';

const BASE_SESSION: PublishResponse = {
  stream: { id: 'str_1', name: 'main', codec: 'opus', frame_us: 10_000, bitrate: 320_000, channels: 2, sample_rate: 48_000 },
  mesh_stream_id: '3001',
  ingest: [{ host: '198.51.100.10', port: 9000, proto: 'aep1-udp', role: 'primary', region: 'us-east' }],
  epoch_samples: 480,
  codec: 'opus',
  admitted: '198.51.100.1',
  ready: true,
  expires_at: '2026-12-05T00:00:00.000Z',
};

describe('publisher edge-ticket CLI argument wiring', () => {
  it('omits --edge-ticket when absent and passes --edge-ticket when present in PublishResponse', () => {
    const withoutTicket = senderArgs(buildSenderPlan(BASE_SESSION, {}, { kind: 'synthetic', signal: 'sine' }, 60));
    expect(withoutTicket).not.toContain('--edge-ticket');

    const ticket = 'TlQBAQABAADmeJwfQvShvQAAAAAAAAfRASNFZ4mrze9rSdIAAAAAB5ex4AURpzf5C3ijfYcjnnE';
    const withTicket = senderArgs(
      buildSenderPlan({ ...BASE_SESSION, edge_ticket: ticket }, {}, { kind: 'synthetic', signal: 'sine' }, 60),
    );
    const idx = withTicket.indexOf('--edge-ticket');
    expect(idx).toBeGreaterThan(-1);
    expect(withTicket[idx + 1]).toBe(ticket);
  });
});
