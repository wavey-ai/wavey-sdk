import { describe, expect, it } from 'vitest';
import {
  ID_PREFIXES,
  base64Decode,
  base64Encode,
  base64UrlEncode,
  idTimeMs,
  isApiKeyId,
  isApiSecret,
  isId,
  isPrefixedSecret,
  isRunId,
  newApiKeyId,
  newApiSecret,
  newId,
  newInviteCode,
  newPrefixedSecret,
  newRunId,
  normaliseInviteCode,
  type IdKind,
} from '../src/index';

describe('ids', () => {
  it('makes prefixed, valid, unique ids for every kind', () => {
    for (const kind of Object.keys(ID_PREFIXES) as IdKind[]) {
      const id = newId(kind);
      expect(id.startsWith(`${ID_PREFIXES[kind]}_`)).toBe(true);
      expect(id).toHaveLength(ID_PREFIXES[kind].length + 1 + 26);
      expect(isId(kind, id)).toBe(true);
    }
    const many = new Set(Array.from({ length: 2000 }, () => newId('stream')));
    expect(many.size).toBe(2000);
  });

  it('covers the prefixes the plan names', () => {
    const prefixes = Object.values(ID_PREFIXES);
    for (const p of ['org', 'prj', 'cld', 'str', 'job', 'agt', 'evt', 'whk', 'ses']) expect(prefixes).toContain(p);
  });

  it('sorts by creation time and encodes it', () => {
    const a = newId('job', 1_700_000_000_000);
    const b = newId('job', 1_700_000_000_001);
    expect(a < b).toBe(true);
    expect(idTimeMs(a)).toBe(1_700_000_000_000);
  });

  it('rejects wrong kinds and malformed ids', () => {
    expect(isId('project', newId('cloud'))).toBe(false);
    expect(isId('project', 'prj_short')).toBe(false);
    expect(isId('project', 'prj_01KBX3J8Q2M4C7V9A0D5E6F7GH')).toBe(false); // upper case
    expect(isId('project', 42)).toBe(false);
  });

  it('API key ids are WK + 12 base32 chars', () => {
    const k = newApiKeyId();
    expect(k).toMatch(/^WK[0-9A-Z]{12}$/);
    expect(isApiKeyId(k)).toBe(true);
    expect(isApiKeyId('WKshort')).toBe(false);
    expect(isApiKeyId('APIabcdefghijk')).toBe(false);
    expect(isApiKeyId('WKIIIIIIIIIIII')).toBe(false); // I is not Crockford
  });

  it('secrets are 43 chars base64url from 32 random bytes', () => {
    const s = newApiSecret();
    expect(s).toHaveLength(43);
    expect(isApiSecret(s)).toBe(true);
    expect(base64Decode(s)).toHaveLength(32);
    expect(newApiSecret()).not.toBe(s);
  });

  it('prefixed bearer secrets', () => {
    const a = newPrefixedSecret('agent_key');
    expect(a.startsWith('wva_')).toBe(true);
    expect(isPrefixedSecret('agent_key', a)).toBe(true);
    expect(isPrefixedSecret('enrolment_token', a)).toBe(false);
    expect(newPrefixedSecret('personal_token').startsWith('wvp_')).toBe(true);
  });

  it('invite codes normalise', () => {
    const c = newInviteCode();
    expect(c).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/);
    expect(normaliseInviteCode(c.toLowerCase().replace(/-/g, ' '))).toBe(c);
    expect(normaliseInviteCode('nope')).toBeNull();
  });

  it('run ids fit Linode labels', () => {
    const r = newRunId();
    expect(isRunId(r)).toBe(true);
    expect(`ntsm-${r}-edge-ap-northeast-12`.length).toBeLessThanOrEqual(64);
  });
});

describe('base64', () => {
  it('matches known vectors', () => {
    const enc = new TextEncoder();
    expect(base64Encode(enc.encode(''))).toBe('');
    expect(base64Encode(enc.encode('f'))).toBe('Zg==');
    expect(base64Encode(enc.encode('fo'))).toBe('Zm8=');
    expect(base64Encode(enc.encode('foo'))).toBe('Zm9v');
    expect(base64Encode(enc.encode('foobar'))).toBe('Zm9vYmFy');
    expect(base64UrlEncode(new Uint8Array([0xfb, 0xff]))).toBe('-_8');
    expect(base64Encode(new Uint8Array([0xfb, 0xff]))).toBe('+/8=');
  });

  it('round-trips random bytes and rejects junk', () => {
    for (let n = 0; n < 40; n++) {
      const b = new Uint8Array(n);
      crypto.getRandomValues(b);
      expect(base64Decode(base64UrlEncode(b))).toEqual(b);
      expect(base64Decode(base64Encode(b))).toEqual(b);
    }
    expect(() => base64Decode('ab$d')).toThrow();
    expect(() => base64Decode('abcde')).toThrow();
  });
});
