// A minimal Cloudflare DNS client and the per-run record manager built on it.
// Used by api.wavey.io (zone token as a Worker secret) and by an agent on
// Wavey's operator host that has a DNS token file of its own. Both refuse,
// in the client itself, any name outside `<label>.<run id>.ntc.wavey.io`:
// no other record of the zone can be written or deleted through this code,
// whatever the caller passes. The token goes only in the Authorization
// header; errors carry Cloudflare's codes and messages, never the token.

import {
  CLOUD_DNS_LIMITS,
  CLOUD_DNS_PARENT,
  CLOUD_DNS_TTL_S,
  cloudDnsDomain,
  cloudDnsRecordProblems,
  isManagedDnsName,
  runIdOfDnsName,
  type CloudDnsRecord,
  type CloudDnsRecordInput,
  type CloudDnsRecordType,
} from './dns';

export const CLOUDFLARE_API_BASE = 'https://api.cloudflare.com/client/v4';

export type DnsFetch = (input: string, init?: RequestInit) => Promise<Response>;

/** A DNS record as Cloudflare returns it (the fields used here). */
export interface CloudflareDnsRecord {
  id: string;
  type: string;
  name: string;
  content: string;
  ttl: number;
  proxied?: boolean;
  comment?: string | null;
  created_on?: string;
}

export class CloudflareDnsError extends Error {
  constructor(
    readonly status: number,
    readonly codes: number[],
    message: string,
  ) {
    super(message);
    this.name = 'CloudflareDnsError';
  }
}

/** Input problems the caller must fix (the API answers 400 with them). */
export class DnsInputError extends Error {
  constructor(readonly problems: string[]) {
    super(problems[0] ?? 'invalid DNS records');
    this.name = 'DnsInputError';
  }
}

export interface CloudflareDnsOptions {
  token: string;
  zoneId: string;
  fetch?: DnsFetch;
  base?: string;
}

function assertManaged(name: string): void {
  if (!isManagedDnsName(name)) throw new Error(`refusing to touch ${name}: only <label>.<run id>.${CLOUD_DNS_PARENT} names are managed`);
}

export class CloudflareDns {
  private readonly fetchFn: DnsFetch;
  private readonly base: string;

  constructor(private readonly opts: CloudflareDnsOptions) {
    if (!/^[0-9a-f]{32}$/.test(opts.zoneId)) throw new Error('the Cloudflare zone id must be 32 hex characters');
    if (!opts.token) throw new Error('no Cloudflare DNS token');
    this.fetchFn = opts.fetch ?? ((input, init) => fetch(input, init));
    this.base = (opts.base ?? CLOUDFLARE_API_BASE).replace(/\/+$/, '');
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<{ result: T; info?: { page?: number; total_pages?: number } }> {
    const res = await this.fetchFn(`${this.base}/zones/${this.opts.zoneId}/dns_records${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.opts.token}`,
        accept: 'application/json',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    type Envelope = { success?: boolean; result?: T; errors?: { code?: number; message?: string }[]; result_info?: { page?: number; total_pages?: number } };
    let json: Envelope | null;
    try {
      json = (await res.json()) as Envelope;
    } catch {
      json = null;
    }
    if (!res.ok || !json || json.success === false) {
      const errors = json?.errors ?? [];
      const msg = errors.map((e) => `${e.code ?? '?'} ${e.message ?? ''}`.trim()).join('; ') || `HTTP ${res.status}`;
      throw new CloudflareDnsError(res.status, errors.map((e) => Number(e.code ?? 0)), `Cloudflare DNS ${method}: ${msg.slice(0, 300)}`);
    }
    return { result: json.result as T, ...(json.result_info ? { info: json.result_info } : {}) };
  }

  /** Records whose name ends with `suffix` (itself under ntc.wavey.io), every page. */
  async listBySuffix(suffix: string, type?: CloudDnsRecordType): Promise<CloudflareDnsRecord[]> {
    const s = suffix.toLowerCase();
    if (!s.endsWith(`.${CLOUD_DNS_PARENT}`) && s !== CLOUD_DNS_PARENT) throw new Error(`refusing to list ${suffix}: not under ${CLOUD_DNS_PARENT}`);
    const out: CloudflareDnsRecord[] = [];
    for (let page = 1; page <= 50; page++) {
      const q = new URLSearchParams({ 'name.endswith': s.startsWith('.') ? s : `.${s}`, per_page: '100', page: String(page) });
      if (type) q.set('type', type);
      const r = await this.call<CloudflareDnsRecord[]>('GET', `?${q.toString()}`);
      out.push(...(r.result ?? []));
      if (!r.info?.total_pages || page >= r.info.total_pages) break;
    }
    // Filters are re-applied here: a provider that ignored one never widens what is touched.
    return out.filter((x) => x.name.toLowerCase().endsWith(s.startsWith('.') ? s : `.${s}`) && (!type || x.type === type));
  }

  async create(rec: CloudDnsRecordInput, comment: string): Promise<CloudflareDnsRecord> {
    assertManaged(rec.name);
    const r = await this.call<CloudflareDnsRecord>('POST', '', { ...rec, ttl: CLOUD_DNS_TTL_S, proxied: false, comment });
    return r.result;
  }

  async update(existing: CloudflareDnsRecord, rec: CloudDnsRecordInput, comment: string): Promise<CloudflareDnsRecord> {
    assertManaged(existing.name);
    assertManaged(rec.name);
    if (!/^[A-Za-z0-9]{1,64}$/.test(existing.id)) throw new Error('bad record id');
    const r = await this.call<CloudflareDnsRecord>('PUT', `/${existing.id}`, { ...rec, ttl: CLOUD_DNS_TTL_S, proxied: false, comment });
    return r.result;
  }

  async remove(existing: CloudflareDnsRecord): Promise<void> {
    assertManaged(existing.name);
    if (!/^[A-Za-z0-9]{1,64}$/.test(existing.id)) throw new Error('bad record id');
    await this.call<unknown>('DELETE', `/${existing.id}`);
  }
}

function view(r: CloudflareDnsRecord): CloudDnsRecord {
  return { id: r.id, type: r.type as CloudDnsRecordType, name: r.name.toLowerCase(), content: r.content, ttl: r.ttl, proxied: false };
}

export interface CloudDnsDeleteFilter {
  type?: CloudDnsRecordType;
  names?: string[];
  content?: string;
}

/**
 * The records of one run: list, upsert, delete. Everything is scoped by the
 * run's domain and re-checked per record (runIdOfDnsName === run id), so a
 * caller can never reach another run's records or any other name.
 */
export class CloudDnsManager {
  constructor(private readonly cf: CloudflareDns) {}

  static comment(cloudId: string, runId: string): string {
    return `wavey cloud ${cloudId} run ${runId} (managed; deleted at teardown)`;
  }

  private async raw(runId: string): Promise<CloudflareDnsRecord[]> {
    const domain = cloudDnsDomain(runId);
    const list = await this.cf.listBySuffix(`.${domain}`);
    return list.filter((r) => (r.type === 'A' || r.type === 'TXT') && runIdOfDnsName(r.name) === runId);
  }

  async records(runId: string): Promise<CloudDnsRecord[]> {
    return (await this.raw(runId)).map(view);
  }

  async upsert(cloudId: string, runId: string, inputs: unknown[], opts: { pruneA?: boolean } = {}): Promise<CloudDnsRecord[]> {
    if (inputs.length > CLOUD_DNS_LIMITS.maxRecordsPerRequest) throw new DnsInputError([`at most ${CLOUD_DNS_LIMITS.maxRecordsPerRequest} records per request`]);
    const problems = inputs.flatMap((r, i) => cloudDnsRecordProblems(r, runId, `records[${i}]`));
    const wanted = (inputs as CloudDnsRecordInput[]).map((r) => ({ type: r.type, name: r.name.toLowerCase(), content: r.content }));
    const aNames = wanted.filter((r) => r.type === 'A').map((r) => r.name);
    const dup = aNames.find((n, i) => aNames.indexOf(n) !== i);
    if (dup) problems.push(`${dup} is named twice (one A record per node)`);
    if (problems.length) throw new DnsInputError(problems);

    const comment = CloudDnsManager.comment(cloudId, runId);
    const current = await this.raw(runId);
    const keep = new Set<string>();
    const out: CloudflareDnsRecord[] = [];
    const pending: Promise<void>[] = [];
    const txtAfter = new Set(current.filter((r) => r.type === 'TXT').map((r) => r.content));
    for (const w of wanted) if (w.type === 'TXT') txtAfter.add(w.content);
    if (txtAfter.size > CLOUD_DNS_LIMITS.maxTxtRecordsPerRun) throw new DnsInputError([`at most ${CLOUD_DNS_LIMITS.maxTxtRecordsPerRun} ACME TXT records per run; delete finished ones first`]);
    const aAfter = new Set([...(opts.pruneA ? [] : current.filter((r) => r.type === 'A').map((r) => r.name.toLowerCase())), ...aNames]);
    if (aAfter.size > CLOUD_DNS_LIMITS.maxARecordsPerRun) throw new DnsInputError([`at most ${CLOUD_DNS_LIMITS.maxARecordsPerRun} A records per run`]);

    for (const w of wanted) {
      if (w.type === 'TXT') {
        const same = current.find((r) => r.type === 'TXT' && r.name.toLowerCase() === w.name && r.content === w.content);
        if (same) {
          keep.add(same.id);
          out.push(same);
        } else {
          pending.push(this.cf.create(w, comment).then((r) => void out.push(r)));
        }
        continue;
      }
      const same = current.filter((r) => r.type === 'A' && r.name.toLowerCase() === w.name);
      const [first, ...extra] = same;
      if (first) {
        keep.add(first.id);
        if (first.content === w.content && first.ttl === CLOUD_DNS_TTL_S && !first.proxied) out.push(first);
        else pending.push(this.cf.update(first, w, comment).then((r) => void out.push(r)));
        // Duplicates by name (a retried create): one record per node.
        for (const x of extra) pending.push(this.cf.remove(x));
        for (const x of extra) keep.add(x.id);
      } else {
        pending.push(this.cf.create(w, comment).then((r) => void out.push(r)));
      }
    }
    for (const r of current) {
      if (keep.has(r.id)) continue;
      if (r.type === 'A' && opts.pruneA) pending.push(this.cf.remove(r));
      else out.push(r);
    }
    await Promise.all(pending);
    return out.map(view).sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name) || a.content.localeCompare(b.content));
  }

  async remove(runId: string, filter: CloudDnsDeleteFilter = {}): Promise<{ deleted: number; records: CloudDnsRecord[] }> {
    const names = filter.names?.map((n) => n.toLowerCase());
    if (names) {
      const bad = names.filter((n) => runIdOfDnsName(n) !== runId);
      if (bad.length) throw new DnsInputError(bad.map((n) => `${n} is not a name of this cloud`));
    }
    const current = await this.raw(runId);
    const victims = current.filter(
      (r) =>
        (!filter.type || r.type === filter.type) &&
        (!names || names.includes(r.name.toLowerCase())) &&
        (filter.content === undefined || r.content === filter.content),
    );
    await Promise.all(victims.map((r) => this.cf.remove(r)));
    const gone = new Set(victims.map((r) => r.id));
    return { deleted: victims.length, records: current.filter((r) => !gone.has(r.id)).map(view) };
  }

  /**
   * Records under ntc.wavey.io whose run is not in `liveRunIds` and that are
   * older than `minAgeMs` (a sweep for runs whose teardown never removed
   * them). Returns how many were deleted.
   */
  async sweepOrphans(liveRunIds: ReadonlySet<string>, nowMs: number, minAgeMs: number): Promise<{ deleted: number; runs: string[] }> {
    const all = await this.cf.listBySuffix(`.${CLOUD_DNS_PARENT}`);
    const victims = all.filter((r) => {
      const run = runIdOfDnsName(r.name);
      if (!run || liveRunIds.has(run) || (r.type !== 'A' && r.type !== 'TXT')) return false;
      const created = r.created_on ? Date.parse(r.created_on) : Number.NaN;
      return Number.isFinite(created) && nowMs - created >= minAgeMs;
    });
    await Promise.all(victims.map((r) => this.cf.remove(r)));
    return { deleted: victims.length, runs: Array.from(new Set(victims.map((r) => runIdOfDnsName(r.name) as string))).sort() };
  }
}
