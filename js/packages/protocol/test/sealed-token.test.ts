import { describe, expect, it } from 'vitest';
import {
  ENDPOINTS,
  LINODE_TOKEN_SCOPES,
  SealError,
  generateSealKeyPair,
  isSealedToken,
  linodeTokenProblem,
  openLinodeToken,
  parseSealedToken,
  sealKeyId,
  sealLinodeToken,
  x25519Available,
} from '../src/index';
import { base64UrlDecode, base64UrlEncode } from '../src/encoding';

const TOKEN = 'a3f1c0d9e8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1';

describe('sealed Linode tokens (ECIES X25519 + HKDF-SHA256 + AES-256-GCM)', () => {
  it('WebCrypto here has X25519', async () => {
    expect(await x25519Available()).toBe(true);
  });

  it('round trips for the right key and org', async () => {
    const k = await generateSealKeyPair();
    const sealed = await sealLinodeToken({ publicKey: k.public_key, orgId: 'org_A', token: TOKEN });
    expect(sealed.startsWith(`wls1.${k.key_id}.`)).toBe(true);
    expect(sealed).not.toContain(TOKEN);
    expect(isSealedToken(sealed)).toBe(true);
    expect(await openLinodeToken({ privateKey: k.private_key, publicKey: k.public_key, orgId: 'org_A', sealed })).toBe(TOKEN);
    expect(await sealKeyId(k.public_key)).toBe(k.key_id);
  });

  it('every seal is fresh (ephemeral key, nonce, iv)', async () => {
    const k = await generateSealKeyPair();
    const a = await sealLinodeToken({ publicKey: k.public_key, orgId: 'org_A', token: TOKEN });
    const b = await sealLinodeToken({ publicKey: k.public_key, orgId: 'org_A', token: TOKEN });
    expect(a).not.toBe(b);
    const pa = parseSealedToken(a);
    const pb = parseSealedToken(b);
    expect(pa?.nonce).not.toBe(pb?.nonce);
    expect(base64UrlEncode(pa!.epk)).not.toBe(base64UrlEncode(pb!.epk));
  });

  it('a wrong agent key cannot open it', async () => {
    const right = await generateSealKeyPair();
    const wrong = await generateSealKeyPair();
    const sealed = await sealLinodeToken({ publicKey: right.public_key, orgId: 'org_A', token: TOKEN });
    await expect(openLinodeToken({ privateKey: wrong.private_key, publicKey: wrong.public_key, orgId: 'org_A', sealed })).rejects.toThrow(/sealed to key/);
    // The other key's private half with the right public key (a lie about the key id) still fails at AES-GCM.
    await expect(openLinodeToken({ privateKey: wrong.private_key, publicKey: right.public_key, orgId: 'org_A', sealed })).rejects.toBeInstanceOf(SealError);
  });

  it('is bound to the org (AAD): another org cannot open it', async () => {
    const k = await generateSealKeyPair();
    const sealed = await sealLinodeToken({ publicKey: k.public_key, orgId: 'org_A', token: TOKEN });
    await expect(openLinodeToken({ privateKey: k.private_key, publicKey: k.public_key, orgId: 'org_B', sealed })).rejects.toThrow(/does not open/);
  });

  it('any changed byte fails (ciphertext, nonce, ephemeral key)', async () => {
    const k = await generateSealKeyPair();
    const sealed = await sealLinodeToken({ publicKey: k.public_key, orgId: 'org_A', token: TOKEN });
    const parts = sealed.split('.');
    for (const i of [2, 3, 4, 5]) {
      const bytes = base64UrlDecode(parts[i] as string);
      bytes[0] = (bytes[0] as number) ^ 1;
      const tampered = [...parts];
      tampered[i] = base64UrlEncode(bytes);
      await expect(openLinodeToken({ privateKey: k.private_key, publicKey: k.public_key, orgId: 'org_A', sealed: tampered.join('.') })).rejects.toBeInstanceOf(SealError);
    }
  });

  it('refuses shapes that are not sealed tokens, and odd plaintexts before sealing', async () => {
    expect(parseSealedToken(TOKEN)).toBeNull();
    expect(parseSealedToken('wls1.a.b.c.d.e')).toBeNull();
    expect(parseSealedToken('x'.repeat(5000))).toBeNull();
    expect(linodeTokenProblem('')).toMatch(/paste/);
    expect(linodeTokenProblem('short')).toMatch(/64/);
    expect(linodeTokenProblem(`${TOKEN} extra`)).toMatch(/spaces/);
    expect(linodeTokenProblem(TOKEN)).toBeNull();
    const k = await generateSealKeyPair();
    await expect(sealLinodeToken({ publicKey: k.public_key, orgId: 'org_A', token: 'nope' })).rejects.toBeInstanceOf(SealError);
    await expect(sealLinodeToken({ publicKey: 'AAAA', orgId: 'org_A', token: TOKEN })).rejects.toThrow(/32 bytes/);
  });

  it('a low-order public key is refused, never used', async () => {
    const zero = base64UrlEncode(new Uint8Array(32));
    await expect(sealLinodeToken({ publicKey: zero, orgId: 'org_A', token: TOKEN })).rejects.toThrow();
  });

  it('lists the scopes to grant and the connection endpoints', () => {
    expect(LINODE_TOKEN_SCOPES.map((s) => `${s.label}:${s.access}`)).toEqual(['Linodes:Read/Write', 'Firewalls:Read/Write', 'VPCs (covers VLANs):Read/Write', 'Events:Read Only']);
    expect(ENDPOINTS.linodeConnectionCreate).toMatchObject({ method: 'POST', path: '/v1/linode/connections' });
    expect(ENDPOINTS.agentLinodeVerify.auth).toEqual(['agent']);
  });
});
