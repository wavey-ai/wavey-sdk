// AccessToken: the token a server hands a listener or publisher (or uses
// itself, with an admin grant, to call the API). The shape is the familiar
// one: construct with key and secret, add a grant, sign.
//
//   const at = new AccessToken(apiKey, apiSecret, { identity: 'listener-42', ttl: '1h' });
//   at.addGrant({ stream: 'main', listen: true });
//   const jwt = await at.toJwt();

import {
  ENV,
  LIMITS,
  createAccessToken,
  verifyAccessToken,
  type AccessTokenClaims,
  type Grants,
  type SecretLookup,
} from '@wavey/protocol';
import { parseDuration } from './duration';
import { readEnv } from './env';

export interface AccessTokenOptions {
  /** Who the token is for; required to sign. */
  identity?: string;
  /** Display name. */
  name?: string;
  /** Seconds or a duration string ("10m", "6h"); default 6 h, at most 24 h. */
  ttl?: number | string;
  /** Free-form string (JSON is common), at most 4096 chars. */
  metadata?: string;
}

/** What `addGrant` takes. Any field may be combined. */
export interface GrantInput {
  /** Stream name in the project, e.g. "main". */
  stream?: string;
  /** Default true when `stream` is set. */
  listen?: boolean;
  /** Default false: a token publishes only when this is true. */
  publish?: boolean;
  /** Whole-project API access (server use only). */
  admin?: boolean;
  /** Scope to one cloud (`cld_...`): read it, and with `manage` change it. */
  cloud?: string;
  manage?: boolean;
}

export class AccessToken {
  readonly apiKey: string;
  private readonly apiSecret: string;
  identity: string | undefined;
  name: string | undefined;
  metadata: string | undefined;
  ttl: number;
  private grants: Grants = {};

  /** Key and secret fall back to WAVEY_API_KEY and WAVEY_API_SECRET. */
  constructor(apiKey?: string, apiSecret?: string, options: AccessTokenOptions = {}) {
    const key = apiKey ?? readEnv(ENV.apiKey);
    const secret = apiSecret ?? readEnv(ENV.apiSecret);
    if (!key || !secret) throw new TypeError(`api key and secret are required (or set ${ENV.apiKey} and ${ENV.apiSecret})`);
    this.apiKey = key;
    this.apiSecret = secret;
    this.identity = options.identity;
    this.name = options.name;
    this.metadata = options.metadata;
    this.ttl = options.ttl === undefined ? LIMITS.tokenDefaultTtlS : parseDuration(options.ttl);
    if (this.ttl > LIMITS.tokenMaxTtlS) throw new RangeError(`ttl must be at most ${LIMITS.tokenMaxTtlS} s (24 h)`);
  }

  /** Merges a grant into the token. Returns this, for chaining. */
  addGrant(grant: GrantInput): this {
    if (grant.stream !== undefined && this.grants.stream?.name !== grant.stream) {
      this.grants.stream = { name: grant.stream };
    }
    if (grant.listen !== undefined || grant.publish !== undefined) {
      const s = this.grants.stream;
      if (!s) throw new TypeError('listen/publish need a stream: addGrant({ stream: "main", listen: true })');
      if (grant.listen !== undefined) s.listen = grant.listen;
      if (grant.publish !== undefined) s.publish = grant.publish;
    }
    if (grant.admin !== undefined) this.grants.admin = grant.admin;
    if (grant.cloud !== undefined) {
      this.grants.cloud = { id: grant.cloud, ...(grant.manage !== undefined ? { manage: grant.manage } : {}) };
    } else if (grant.manage !== undefined) {
      if (!this.grants.cloud) throw new TypeError('manage needs a cloud: addGrant({ cloud: "cld_...", manage: true })');
      this.grants.cloud.manage = grant.manage;
    }
    return this;
  }

  /**
   * The grants as they will be signed. A stream grant always carries an
   * explicit `listen` (true unless set false), so the token means the same
   * whether a verifier treats a missing `listen` as open or as closed.
   */
  getGrants(): Grants {
    const g = structuredClone(this.grants);
    if (g.stream && g.stream.listen === undefined) g.stream.listen = true;
    return g;
  }

  /** Signs the token (HS256 with the API secret). */
  async toJwt(): Promise<string> {
    if (!this.identity) throw new TypeError('identity is required: new AccessToken(key, secret, { identity })');
    return createAccessToken({
      keyId: this.apiKey,
      secret: this.apiSecret,
      identity: this.identity,
      grants: this.getGrants(),
      ttlS: this.ttl,
      ...(this.name !== undefined ? { name: this.name } : {}),
      ...(this.metadata !== undefined ? { metadata: this.metadata } : {}),
    });
  }
}

/** Checks tokens signed with a key (the reverse of AccessToken). */
export class TokenVerifier {
  private readonly secret: string | SecretLookup;
  constructor(apiKeyOrLookup: string | SecretLookup, apiSecret?: string) {
    if (typeof apiKeyOrLookup === 'function') this.secret = apiKeyOrLookup;
    else {
      if (!apiSecret) throw new TypeError('api secret is required');
      const key = apiKeyOrLookup;
      this.secret = (kid: string) => (kid === key ? apiSecret : null);
    }
  }

  /** Returns the claims or throws JwtError (`bad_signature`, `expired`, `unknown_key`, ...). */
  verify(token: string): Promise<AccessTokenClaims> {
    return verifyAccessToken(token, this.secret);
  }
}
