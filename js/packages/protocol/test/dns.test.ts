import { describe, expect, it } from 'vitest';
import {
  CloudDnsManager,
  CloudflareDns,
  CloudflareDnsError,
  DnsInputError,
  acmeChallengeName,
  certificateNames,
  cloudDnsDomain,
  cloudDnsRecordProblems,
  isPublicIpv4,
  nodeDnsName,
  runIdOfDnsName,
} from '../src/index';
import { FakeCloudflare } from './support/fake-cloudflare';

const RUN = 'wvabc12345';
const OTHER = 'wvzzz99999';
const TXT = 'a'.repeat(43);

function setup() {
  const cf = new FakeCloudflare();
  const client = new CloudflareDns({ token: cf.token, zoneId: cf.zoneId, fetch: cf.fetch });
  return { cf, client, dns: new CloudDnsManager(client) };
}

describe('cloud DNS names', () => {
  it('builds per-run names under ntc.wavey.io', () => {
    expect(cloudDnsDomain(RUN)).toBe('wvabc12345.ntc.wavey.io');
    expect(nodeDnsName('new-edge-1', RUN)).toBe('new-edge-1.wvabc12345.ntc.wavey.io');
    expect(acmeChallengeName(RUN)).toBe('_acme-challenge.wvabc12345.ntc.wavey.io');
    expect(certificateNames(RUN)).toEqual(['wvabc12345.ntc.wavey.io', '*.wvabc12345.ntc.wavey.io']);
    expect(() => cloudDnsDomain('evil.com')).toThrow();
    expect(() => nodeDnsName('a.b', RUN)).toThrow();
  });

  it('finds the run of a managed name and nothing else', () => {
    expect(runIdOfDnsName('new-edge-1.wvabc12345.ntc.wavey.io')).toBe(RUN);
    expect(runIdOfDnsName('_acme-challenge.wvabc12345.ntc.wavey.io')).toBe(RUN);
    for (const n of ['wavey.io', 'api.wavey.io', 'ntc.wavey.io', 'wvabc12345.ntc.wavey.io', 'a.b.wvabc12345.ntc.wavey.io', 'x.notarun.ntc.wavey.io', 'x.wvabc12345.ntc.wavey.io.evil.com', 'x.wvabc12345.ntc-wavey.io']) {
      expect(runIdOfDnsName(n), n).toBeNull();
    }
  });

  it('accepts only public IPv4 addresses', () => {
    expect(isPublicIpv4('198.51.100.42')).toBe(true);
    for (const ip of ['10.0.0.1', '127.0.0.1', '192.168.1.1', '172.16.0.1', '100.64.0.1', '169.254.1.1', '0.1.2.3', '224.0.0.1', '1.2.3', '01.2.3.4', '256.1.1.1']) expect(isPublicIpv4(ip), ip).toBe(false);
  });

  it('checks records against the run', () => {
    expect(cloudDnsRecordProblems({ type: 'A', name: `new-edge-1.${RUN}.ntc.wavey.io`, content: '203.0.113.5' }, RUN)).toEqual([]);
    expect(cloudDnsRecordProblems({ type: 'TXT', name: `_acme-challenge.${RUN}.ntc.wavey.io`, content: TXT }, RUN)).toEqual([]);
    expect(cloudDnsRecordProblems({ type: 'A', name: `new-edge-1.${OTHER}.ntc.wavey.io`, content: '203.0.113.5' }, RUN).join()).toMatch(/not a name of this cloud/);
    expect(cloudDnsRecordProblems({ type: 'A', name: 'api.wavey.io', content: '203.0.113.5' }, RUN).length).toBe(1);
    expect(cloudDnsRecordProblems({ type: 'TXT', name: `new-edge-1.${RUN}.ntc.wavey.io`, content: TXT }, RUN).join()).toMatch(/TXT records go on/);
    expect(cloudDnsRecordProblems({ type: 'TXT', name: `_acme-challenge.${RUN}.ntc.wavey.io`, content: 'v=spf1 include:evil' }, RUN).join()).toMatch(/dns-01 value/);
    expect(cloudDnsRecordProblems({ type: 'CNAME', name: `x.${RUN}.ntc.wavey.io`, content: 'evil.com' }, RUN).join()).toMatch(/A or TXT/);
    expect(cloudDnsRecordProblems({ type: 'A', name: `_acme-challenge.${RUN}.ntc.wavey.io`, content: '203.0.113.5' }, RUN).join()).toMatch(/TXT records only/);
  });
});

describe('CloudDnsManager over a fake Cloudflare', () => {
  it('upserts A records by name, adds TXT values, and never touches other names', async () => {
    const { cf, dns } = setup();
    const apex = cf.seed('A', 'wavey.io', '192.0.2.1');
    const other = cf.seed('A', `new-edge-1.${OTHER}.ntc.wavey.io`, '203.0.113.99');
    let recs = await dns.upsert('cld_1', RUN, [
      { type: 'A', name: `new-edge-1.${RUN}.ntc.wavey.io`, content: '203.0.113.1' },
      { type: 'A', name: `new-edge-2.${RUN}.ntc.wavey.io`, content: '203.0.113.2' },
      { type: 'TXT', name: `_acme-challenge.${RUN}.ntc.wavey.io`, content: TXT },
    ]);
    expect(recs.map((r) => `${r.type} ${r.name} ${r.content}`)).toEqual([
      `A new-edge-1.${RUN}.ntc.wavey.io 203.0.113.1`,
      `A new-edge-2.${RUN}.ntc.wavey.io 203.0.113.2`,
      `TXT _acme-challenge.${RUN}.ntc.wavey.io ${TXT}`,
    ]);
    const created = cf.byName(`new-edge-1.${RUN}.ntc.wavey.io`)[0];
    expect(created).toMatchObject({ ttl: 60, proxied: false });
    expect(created?.comment).toContain('cld_1');

    // Same set again: no writes. A changed address: one PUT. Prune: the dropped edge goes.
    const before = cf.writes().length;
    await dns.upsert('cld_1', RUN, [{ type: 'A', name: `new-edge-1.${RUN}.ntc.wavey.io`, content: '203.0.113.1' }]);
    expect(cf.writes().length).toBe(before);
    recs = await dns.upsert('cld_1', RUN, [{ type: 'A', name: `new-edge-1.${RUN}.ntc.wavey.io`, content: '203.0.113.7' }], { pruneA: true });
    expect(recs.filter((r) => r.type === 'A').map((r) => r.content)).toEqual(['203.0.113.7']);
    expect(recs.filter((r) => r.type === 'TXT')).toHaveLength(1);
    expect(cf.records.get(apex.id)).toBeDefined();
    expect(cf.records.get(other.id)).toBeDefined();
    for (const w of cf.writes()) expect(w.path.includes(apex.id) || w.path.includes(other.id)).toBe(false);
  });

  it('refuses names of another run or outside the parent before calling Cloudflare', async () => {
    const { cf, dns } = setup();
    await expect(dns.upsert('cld_1', RUN, [{ type: 'A', name: 'api.wavey.io', content: '203.0.113.1' }])).rejects.toBeInstanceOf(DnsInputError);
    await expect(dns.upsert('cld_1', RUN, [{ type: 'A', name: `x.${OTHER}.ntc.wavey.io`, content: '203.0.113.1' }])).rejects.toBeInstanceOf(DnsInputError);
    await expect(dns.remove(RUN, { names: [`x.${OTHER}.ntc.wavey.io`] })).rejects.toBeInstanceOf(DnsInputError);
    expect(cf.calls).toHaveLength(0);
  });

  it('deletes by filter or everything of the run, across pages', async () => {
    const { cf, dns } = setup();
    cf.pageSize = 3;
    const keep = cf.seed('A', `new-edge-1.${OTHER}.ntc.wavey.io`, '203.0.113.99');
    const inputs = Array.from({ length: 7 }, (_, i) => ({ type: 'A' as const, name: `new-edge-${i + 1}.${RUN}.ntc.wavey.io`, content: `203.0.113.${i + 1}` }));
    await dns.upsert('cld_1', RUN, [...inputs, { type: 'TXT', name: acmeChallengeName(RUN), content: TXT }, { type: 'TXT', name: acmeChallengeName(RUN), content: 'b'.repeat(43) }]);
    expect(await dns.records(RUN)).toHaveLength(9);
    let r = await dns.remove(RUN, { type: 'TXT', names: [acmeChallengeName(RUN)], content: TXT });
    expect(r.deleted).toBe(1);
    r = await dns.remove(RUN);
    expect(r.deleted).toBe(8);
    expect(r.records).toEqual([]);
    expect([...cf.records.values()]).toEqual([keep]);
  });

  it('enforces the per-run limits', async () => {
    const { dns } = setup();
    const txt = (c: string) => ({ type: 'TXT' as const, name: acmeChallengeName(RUN), content: c.repeat(43) });
    await dns.upsert('cld_1', RUN, [txt('a'), txt('b'), txt('c'), txt('d')]);
    await expect(dns.upsert('cld_1', RUN, [txt('e')])).rejects.toThrow(/at most 4/);
    const many = Array.from({ length: 65 }, (_, i) => ({ type: 'A' as const, name: `n${i}.${RUN}.ntc.wavey.io`, content: '203.0.113.1' }));
    await expect(dns.upsert('cld_1', RUN, many)).rejects.toThrow(/at most 64/);
  });

  it('sweeps records of runs that are no longer live, after a grace period', async () => {
    const { cf, dns } = setup();
    const old = '2026-11-24T00:00:00.000Z';
    cf.seed('A', `new-edge-1.${OTHER}.ntc.wavey.io`, '203.0.113.9', old);
    cf.seed('TXT', `_acme-challenge.${OTHER}.ntc.wavey.io`, TXT, old);
    const live = cf.seed('A', `new-edge-1.${RUN}.ntc.wavey.io`, '203.0.113.1', old);
    const fresh = cf.seed('A', `new-edge-1.wvfff00000.ntc.wavey.io`, '203.0.113.3', '2026-11-24T05:59:00.000Z');
    const unrelated = cf.seed('A', 'app.wavey.io', '192.0.2.1', old);
    const r = await dns.sweepOrphans(new Set([RUN]), Date.parse('2026-11-24T06:00:00.000Z'), 15 * 60_000);
    expect(r).toEqual({ deleted: 2, runs: [OTHER] });
    expect([...cf.records.values()].map((x) => x.id).sort()).toEqual([live.id, fresh.id, unrelated.id].sort());
  });

  it('surfaces Cloudflare errors without the token', async () => {
    const { cf } = setup();
    const bad = new CloudDnsManager(new CloudflareDns({ token: 'wrong-token', zoneId: cf.zoneId, fetch: cf.fetch }));
    const e = await bad.records(RUN).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(CloudflareDnsError);
    expect(String((e as Error).message)).not.toContain('wrong-token');
    expect((e as CloudflareDnsError).status).toBe(403);
    expect(() => new CloudflareDns({ token: 't', zoneId: 'not-a-zone' })).toThrow();
  });
});
