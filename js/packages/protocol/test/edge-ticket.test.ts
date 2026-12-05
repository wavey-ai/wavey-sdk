import { describe, expect, it } from 'vitest';
import {
  EdgeTicketError,
  FLAG_WILDCARD_STREAM,
  PERM_ADMIN,
  PERM_LISTEN,
  PERM_PUBLISH,
  TICKET_B64_LEN,
  TICKET_BYTES,
  TICKET_VERSION,
  parseEdgeTicketUnverified,
  signEdgeTicket,
  signEdgeTicketB64,
  tenantIdFromString,
  verifyEdgeTicketB64,
  type EdgeTicketClaims,
} from '../src/index';

const RUST_TEST_KEY = Uint8Array.from(Array.from({ length: 32 }, (_, i) => i + 1));

describe('NTL1 edge-ticket wire format & cross-language Rust parity', () => {
  it('matches wavey-ai/needletail crates/edge-auth bit-for-bit test vector', async () => {
    const tenantId = await tenantIdFromString('prj_demo_01');
    expect(tenantId).toBe(16607195284009951677n);

    const claims: EdgeTicketClaims = {
      version: 1,
      perms: PERM_LISTEN,
      kid: 1,
      flags: 0,
      tenantId,
      streamId: 2001n,
      sessionId: 0x0123456789abcdefn,
      expSec: 1800000000,
      grantEpoch: 7,
    };

    const raw = await signEdgeTicket(claims, RUST_TEST_KEY);
    expect(raw.byteLength).toBe(TICKET_BYTES);
    expect(raw[0]).toBe(0x4e); // 'N'
    expect(raw[1]).toBe(0x54); // 'T'

    const b64 = await signEdgeTicketB64(claims, RUST_TEST_KEY);
    expect(b64.length).toBe(TICKET_B64_LEN);
    expect(b64).toBe('TlQBAQABAADmeJwfQvShvQAAAAAAAAfRASNFZ4mrze9rSdIAAAAAB5ex4AURpzf5C3ijfYcjnnE');

    const verified = await verifyEdgeTicketB64(b64, RUST_TEST_KEY);
    expect(verified).toEqual(claims);

    const parsed = parseEdgeTicketUnverified(b64);
    expect(parsed.claims).toEqual(claims);
    expect(parsed.body.byteLength).toBe(40);
    expect(parsed.mac.byteLength).toBe(16);
  });

  it('rejects tampered bytes, wrong key, bad length, bad magic, and unsupported version', async () => {
    const claims: EdgeTicketClaims = {
      version: TICKET_VERSION,
      perms: PERM_LISTEN | PERM_PUBLISH | PERM_ADMIN,
      kid: 42,
      flags: FLAG_WILDCARD_STREAM,
      tenantId: await tenantIdFromString('org_acme'),
      streamId: 0n,
      sessionId: 0xffff_ffff_ffff_ff01n,
      expSec: 1_900_000_000,
      grantEpoch: 999,
    };
    const b64 = await signEdgeTicketB64(claims, RUST_TEST_KEY);
    expect(await verifyEdgeTicketB64(b64, RUST_TEST_KEY)).toEqual(claims);

    // Wrong key fails MAC
    const wrongKey = new Uint8Array(RUST_TEST_KEY);
    wrongKey[31] = (wrongKey[31] ?? 0) ^ 0xff;
    await expect(verifyEdgeTicketB64(b64, wrongKey)).rejects.toMatchObject({ code: 'invalid_mac' });

    // Tampered character fails MAC
    const tampered = b64.slice(0, 15) + (b64[15] === 'A' ? 'B' : 'A') + b64.slice(16);
    await expect(verifyEdgeTicketB64(tampered, RUST_TEST_KEY)).rejects.toBeInstanceOf(EdgeTicketError);

    // Wrong length
    expect(() => parseEdgeTicketUnverified(b64.slice(0, 74))).toThrow(EdgeTicketError);
    expect(() => parseEdgeTicketUnverified(b64 + '=')).toThrow(EdgeTicketError);

    // Bad magic and unsupported version on raw bytes
    const raw = await signEdgeTicket(claims, RUST_TEST_KEY);
    const badMagic = new Uint8Array(raw);
    badMagic[0] = 0x00;
    expect(() => parseEdgeTicketUnverified(badMagic)).toThrow(/magic/);

    const badVer = new Uint8Array(raw);
    badVer[2] = 2;
    expect(() => parseEdgeTicketUnverified(badVer)).toThrow(/version/);
  });
});
