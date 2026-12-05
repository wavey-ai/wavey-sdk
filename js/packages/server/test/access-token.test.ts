import { describe, expect, it } from 'vitest';
import { decodeJwt, newApiKeyId, newApiSecret, verifyAccessToken } from '@wavey/protocol';
import { AccessToken, TokenVerifier, parseDuration } from '../src';

const key = newApiKeyId();
const secret = newApiSecret();

describe('AccessToken', () => {
  it('signs a listen token with the familiar constructor and addGrant calls', async () => {
    const at = new AccessToken(key, secret, { identity: 'listener-42', name: 'Ada', ttl: '1h', metadata: '{"seat":"A1"}' });
    at.addGrant({ stream: 'main', listen: true });
    const jwt = await at.toJwt();
    const claims = await verifyAccessToken(jwt, secret);
    expect(claims.iss).toBe(key);
    expect(claims.sub).toBe('listener-42');
    expect(claims.name).toBe('Ada');
    expect(claims.metadata).toBe('{"seat":"A1"}');
    expect(claims.exp - claims.nbf).toBe(3600);
    expect(claims.grants).toEqual({ stream: { name: 'main', listen: true } });
    expect(decodeJwt(jwt).header.kid).toBe(key);
  });

  it('defaults to 6 h and refuses more than 24 h', async () => {
    const at = new AccessToken(key, secret, { identity: 'x' });
    expect(at.ttl).toBe(6 * 3600);
    expect(() => new AccessToken(key, secret, { identity: 'x', ttl: '25h' })).toThrow(RangeError);
  });

  it('merges grants on the same stream and replaces on another', () => {
    const at = new AccessToken(key, secret, { identity: 'p' });
    at.addGrant({ stream: 'main', listen: true }).addGrant({ stream: 'main', publish: true });
    expect(at.getGrants().stream).toEqual({ name: 'main', listen: true, publish: true });
    at.addGrant({ stream: 'other' });
    expect(at.getGrants().stream).toEqual({ name: 'other', listen: true });
    at.addGrant({ publish: true });
    expect(at.getGrants().stream).toEqual({ name: 'other', listen: true, publish: true });
  });

  it('adds admin and cloud grants', async () => {
    const at = new AccessToken(key, secret, { identity: 'ops' });
    at.addGrant({ admin: true }).addGrant({ cloud: 'cld_123', manage: true });
    const claims = await verifyAccessToken(await at.toJwt(), secret);
    expect(claims.grants).toEqual({ admin: true, cloud: { id: 'cld_123', manage: true } });
  });

  it('rejects listen without a stream and a missing identity', async () => {
    const at = new AccessToken(key, secret);
    expect(() => at.addGrant({ listen: true })).toThrow(/need a stream/);
    expect(() => at.addGrant({ manage: true })).toThrow(/needs a cloud/);
    await expect(at.toJwt()).rejects.toThrow(/identity is required/);
  });

  it('needs key and secret', () => {
    expect(() => new AccessToken(undefined, undefined)).toThrow(/api key and secret/);
  });

  it('round-trips through TokenVerifier and rejects another key', async () => {
    const jwt = await new AccessToken(key, secret, { identity: 'a' }).addGrant({ stream: 's' }).toJwt();
    await expect(new TokenVerifier(key, secret).verify(jwt)).resolves.toMatchObject({ sub: 'a' });
    await expect(new TokenVerifier(newApiKeyId(), secret).verify(jwt)).rejects.toMatchObject({ code: 'unknown_key' });
    await expect(new TokenVerifier(key, newApiSecret()).verify(jwt)).rejects.toMatchObject({ code: 'bad_signature' });
  });
});

describe('parseDuration', () => {
  it.each([
    [90, 90],
    ['90', 90],
    ['90s', 90],
    ['10m', 600],
    ['6h', 21600],
    ['1d', 86400],
    ['1h30m', 5400],
  ])('%s -> %i', (input, out) => expect(parseDuration(input)).toBe(out));

  it.each(['', 'abc', '10x', '-5', '1h junk', 0, -1])('rejects %s', (input) => {
    expect(() => parseDuration(input as string | number)).toThrow(RangeError);
  });
});
