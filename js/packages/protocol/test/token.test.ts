import { describe, expect, it } from 'vitest';
import {
  JwtError,
  base64UrlEncodeText,
  canListen,
  canManageCloud,
  canPublish,
  canViewCloud,
  createAccessToken,
  decodeJwt,
  newApiKeyId,
  newApiSecret,
  signJwt,
  verifyAccessToken,
  verifyJwt,
} from '../src/index';

const secret = 'test-secret-that-is-long-enough-0123456789';
const now = 1_790_000_000;

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(JwtError);
    return (e as JwtError).code;
  }
  throw new Error('expected rejection');
}

describe('signJwt / verifyJwt', () => {
  it('round-trips a payload', async () => {
    const t = await signJwt({ sub: 'a', exp: now + 60, n: 1 }, secret);
    const { header, payload } = await verifyJwt(t, secret, { nowS: now });
    expect(header).toEqual({ alg: 'HS256', typ: 'JWT' });
    expect(payload).toEqual({ sub: 'a', exp: now + 60, n: 1 });
  });

  it('matches a known HS256 vector (RFC 7515-style, computed independently)', async () => {
    // Header {"alg":"HS256","typ":"JWT"}, payload {"sub":"1234567890","name":"John Doe","iat":1516239022}, secret "your-256-bit-secret"
    const known =
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const { payload } = await verifyJwt(known, 'your-256-bit-secret', { requireExp: false });
    expect(payload['name']).toBe('John Doe');
    const ours = await signJwt({ sub: '1234567890', name: 'John Doe', iat: 1516239022 }, 'your-256-bit-secret');
    expect(ours).toBe(known);
  });

  it('rejects a wrong secret', async () => {
    const t = await signJwt({ exp: now + 60 }, secret);
    expect(await code(verifyJwt(t, 'other-secret', { nowS: now }))).toBe('bad_signature');
  });

  it('rejects a tampered payload', async () => {
    const t = await signJwt({ sub: 'alice', exp: now + 60 }, secret);
    const [h, , s] = t.split('.');
    const forged = `${h}.${base64UrlEncodeText(JSON.stringify({ sub: 'mallory', exp: now + 60 }))}.${s}`;
    expect(await code(verifyJwt(forged, secret, { nowS: now }))).toBe('bad_signature');
  });

  it('rejects a tampered signature', async () => {
    const t = await signJwt({ exp: now + 60 }, secret);
    const last = t.at(-1) === 'A' ? 'B' : 'A';
    expect(await code(verifyJwt(t.slice(0, -1) + last, secret, { nowS: now }))).toBe('bad_signature');
  });

  it('enforces exp and nbf with leeway', async () => {
    const t = await signJwt({ nbf: now, exp: now + 60 }, secret);
    expect(await code(verifyJwt(t, secret, { nowS: now + 60, leewayS: 0 }))).toBe('expired');
    await expect(verifyJwt(t, secret, { nowS: now + 60, leewayS: 30 })).resolves.toBeTruthy();
    expect(await code(verifyJwt(t, secret, { nowS: now - 10, leewayS: 0 }))).toBe('not_yet_valid');
    await expect(verifyJwt(t, secret, { nowS: now - 10, leewayS: 30 })).resolves.toBeTruthy();
  });

  it('requires exp by default', async () => {
    const t = await signJwt({ sub: 'x' }, secret);
    expect(await code(verifyJwt(t, secret))).toBe('missing_exp');
    await expect(verifyJwt(t, secret, { requireExp: false })).resolves.toBeTruthy();
  });

  it('rejects alg none and other algorithms', async () => {
    const none = `${base64UrlEncodeText('{"alg":"none"}')}.${base64UrlEncodeText('{"exp":9999999999}')}.`;
    expect(await code(verifyJwt(none, secret))).toBe('unsupported_alg');
    const hs512 = `${base64UrlEncodeText('{"alg":"HS512"}')}.${base64UrlEncodeText('{}')}.abc`;
    expect(await code(verifyJwt(hs512, secret))).toBe('unsupported_alg');
  });

  it('rejects malformed tokens', async () => {
    expect(await code(verifyJwt('a.b', secret))).toBe('malformed');
    expect(await code(verifyJwt('!!!.###.$$$', secret))).toBe('malformed');
    expect(() => decodeJwt(`${base64UrlEncodeText('[1]')}.${base64UrlEncodeText('{}')}.x`)).toThrow(JwtError);
  });
});

describe('access tokens', () => {
  const keyId = newApiKeyId();
  const apiSecret = newApiSecret();

  it('creates and verifies a listener token with default grants', async () => {
    const t = await createAccessToken({ keyId, secret: apiSecret, identity: 'listener-1', grants: { stream: { name: 'main' } }, nowS: now });
    const claims = await verifyAccessToken(t, apiSecret, { nowS: now + 10 });
    expect(claims.iss).toBe(keyId);
    expect(claims.sub).toBe('listener-1');
    expect(claims.exp - claims.nbf).toBe(6 * 3600);
    expect(decodeJwt(t).header.kid).toBe(keyId);
    expect(canListen(claims, 'main')).toBe(true);
    expect(canListen(claims, 'other')).toBe(false);
    expect(canPublish(claims, 'main')).toBe(false);
  });

  it('publish needs an explicit grant; listen can be turned off', async () => {
    const t = await createAccessToken({ keyId, secret: apiSecret, identity: 'pub', grants: { stream: { name: 'main', publish: true, listen: false } }, nowS: now });
    const claims = await verifyAccessToken(t, apiSecret, { nowS: now });
    expect(canPublish(claims, 'main')).toBe(true);
    expect(canListen(claims, 'main')).toBe(false);
  });

  it('cloud grants and admin', async () => {
    const view = await verifyAccessToken(
      await createAccessToken({ keyId, secret: apiSecret, identity: 'ops', grants: { cloud: { id: 'cld_x' } }, nowS: now }),
      apiSecret,
      { nowS: now },
    );
    expect(canViewCloud(view, 'cld_x')).toBe(true);
    expect(canManageCloud(view, 'cld_x')).toBe(false);
    const admin = await verifyAccessToken(
      await createAccessToken({ keyId, secret: apiSecret, identity: 'server', grants: { admin: true }, nowS: now }),
      apiSecret,
      { nowS: now },
    );
    expect(canManageCloud(admin, 'cld_anything')).toBe(true);
  });

  it('looks up the secret by iss and rejects unknown keys', async () => {
    const t = await createAccessToken({ keyId, secret: apiSecret, identity: 'a', grants: { stream: { name: 'main' } }, nowS: now });
    const lookup = async (id: string) => (id === keyId ? apiSecret : null);
    await expect(verifyAccessToken(t, lookup, { nowS: now })).resolves.toMatchObject({ sub: 'a' });
    const other = newApiKeyId();
    const t2 = await createAccessToken({ keyId: other, secret: apiSecret, identity: 'a', grants: { stream: { name: 'main' } }, nowS: now });
    expect(await code(verifyAccessToken(t2, lookup, { nowS: now }))).toBe('unknown_key');
  });

  it('expires', async () => {
    const t = await createAccessToken({ keyId, secret: apiSecret, identity: 'a', grants: { stream: { name: 'main' } }, ttlS: 60, nowS: now });
    expect(await code(verifyAccessToken(t, apiSecret, { nowS: now + 3600 }))).toBe('expired');
  });

  it('refuses bad options and claims', async () => {
    await expect(createAccessToken({ keyId, secret: apiSecret, identity: 'a', grants: { stream: { name: 'm' } }, ttlS: 25 * 3600 })).rejects.toThrow(RangeError);
    await expect(createAccessToken({ keyId: 'APIxyz', secret: apiSecret, identity: 'a', grants: { admin: true } })).rejects.toThrow(/iss/);
    await expect(createAccessToken({ keyId, secret: apiSecret, identity: '', grants: { admin: true } })).rejects.toThrow(/sub/);
    await expect(createAccessToken({ keyId, secret: apiSecret, identity: 'a', grants: {} })).rejects.toThrow(/grants/);
    // A validly signed token with a lifetime over 24 h is refused on verify.
    const long = await signJwt({ iss: keyId, sub: 'a', nbf: now, exp: now + 48 * 3600, grants: { admin: true } }, apiSecret);
    expect(await code(verifyAccessToken(long, apiSecret, { nowS: now }))).toBe('invalid_claims');
  });
});
