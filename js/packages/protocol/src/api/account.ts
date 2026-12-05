// Accounts: sign-up (invite only), sign-in, the current user, CLI personal
// tokens, the public waitlist and admin invites.

import type { Grants } from '../token';
import type { IsoTime } from './common';

export type OrgRole = 'owner' | 'admin' | 'member';

export interface User {
  id: string;
  email: string;
  name: string | null;
  /** Wavey staff: may manage invites and see the waitlist. */
  is_admin: boolean;
  created_at: IsoTime;
}

export interface Org {
  id: string;
  name: string;
  slug: string;
  /** Plan label; 'preview' while invite-only. */
  plan: 'preview';
  created_at: IsoTime;
}

export interface OrgMembership {
  org: Org;
  role: OrgRole;
}

// POST /v1/auth/signup  (public; invite code and Turnstile required)
export interface SignupRequest {
  invite_code: string;
  email: string;
  /** At least 12 characters. */
  password: string;
  name?: string;
  /** Name of the org created for the user, unless the invite names an org. */
  org_name?: string;
  turnstile_token: string;
}

export interface SignupResponse {
  user: User;
  orgs: OrgMembership[];
}

// POST /v1/admin/users  (staff only). Makes an account the way sign-up does,
// with staff auth standing in for Turnstile. Uses the given invite code, or
// mints one in the caller's name and claims it at once, so the invites table
// records who made the account. Starts no session: the new user signs in.
export interface AdminUserCreateRequest {
  email: string;
  /** At least 12 characters. */
  password: string;
  name?: string;
  /** Name of the org created for the user, unless the invite names an org. */
  org_name?: string;
  /** An unused invite; omitted, a new one is made by the caller and used. */
  invite_code?: string;
  /** Join this org (as member) when a new invite is made; ignored with invite_code. */
  org_id?: string;
}

export interface AdminUserCreateResponse {
  user: User;
  orgs: OrgMembership[];
  /** The invite the account used. */
  invite_code: string;
}

export const MIN_PASSWORD_LENGTH = 12;

// POST /v1/auth/login  (public; sets the wavey_session cookie)
export interface LoginRequest {
  email: string;
  password: string;
  /** Required after repeated failures (the API answers turnstile_failed). */
  turnstile_token?: string;
}

// POST /v1/auth/zeroth  (public; exchanges Wavey ID / Zeroth OIDC PKCE code for wavey_session cookie)
export interface ZerothExchangeRequest {
  code: string;
  code_verifier: string;
  redirect_uri: string;
}

// POST /v1/auth/magic/request  (public; sends a branded magic link + 6-digit code via Zeroth signed headless API)
export interface MagicLinkRequestBody {
  email: string;
}

export interface MagicLinkRequestResponse {
  ok: true;
  expires_in_seconds: number;
}

// POST /v1/auth/magic/poll  (public; polls magic-link status or submits 6-digit verification code using HttpOnly binding cookie)
export interface MagicLinkPollBody {
  code?: string;
}

export type MagicLinkPollStatus =
  | 'pending'
  | 'verification_required'
  | 'complete'
  | 'expired'
  | 'invalid_code'
  | 'locked';

export interface MagicLinkPollResponse {
  status: MagicLinkPollStatus;
  remaining_attempts?: number;
  message?: string;
  user?: User;
  orgs?: OrgMembership[];
}

// POST /v1/auth/magic/consume  (public; confirms emailed magic link token on app.wavey.io and sets wavey_session)
export interface MagicLinkConsumeBody {
  token: string;
}

export interface MagicLinkConsumeResponse {
  ok: true;
  same_browser: boolean;
  user: User;
  orgs: OrgMembership[];
}

export interface LoginResponse {
  user: User;
  orgs: OrgMembership[];
}

// POST /v1/auth/logout  (session) -> Ok

// GET /v1/me
export interface MeResponse {
  user: User;
  orgs: OrgMembership[];
  /** How the request was authenticated. */
  auth: 'session' | 'personal_token';
}

// GET /v1/whoami -> WhoamiResponse   (wave 8; a session, a personal token or an admin token)
// What the credential of the request is and may reach, so a client need not
// decode a token itself: for an admin token (an API key's JWT, admin or one
// cloud) its project, grants, cloud and expiry; for a user, the user and when
// the login expires. Never a secret, a token or a token's hash. A token with
// only a stream grant (listen, publish) is refused (403), as everywhere but
// /v1/listen and /v1/publish.
export interface WhoamiResponse {
  kind: 'admin_token' | 'session' | 'personal_token';
  /**
   * An admin token's project: the project of the API key that signed it,
   * the only one it reaches (pass its id or slug as {project}). Null for a
   * user, who reaches the projects of their orgs (GET /v1/me, /v1/projects).
   */
  project: WhoamiProject | null;
  /** An admin token's grants, as signed (admin, cloud, and stream when it has one). Null for a user. */
  grants: Grants | null;
  /**
   * The cloud of a token limited to one cloud (a cloud grant without
   * admin): its id and name, and whether the token may change it (manage).
   * Null for a whole-project token and for a user. Also null when the grant
   * names no cloud of the token's project: every cloud endpoint answers such
   * a token 404 (grants.cloud.id still says which id it names).
   */
  cloud: WhoamiCloud | null;
  /** The API key id (WK...) that signed an admin token (its `iss`); null for a user. */
  key_id: string | null;
  /** An admin token's identity (`sub`); null for a user. */
  subject: string | null;
  /** The user of a session or personal token; null for an admin token. */
  user: User | null;
  /**
   * When the credential stops working: the admin token's `exp`, or the
   * personal token's or session's expiry. Earlier if the key or the token
   * is revoked.
   *
   * For an admin token this is the TOKEN's expiry, never the API key's: an
   * API key (WK…) has no expiry at all; it works until it is revoked
   * (DELETE /v1/projects/{p}/keys/{key}), and a 200 from whoami says it is
   * not revoked now. A token you mint yourself expires when you chose
   * (`ttlS`, default LIMITS.tokenDefaultTtlS, 6 h; at most
   * LIMITS.tokenMaxTtlS, 24 h). The server SDKs (TypeScript, Python, Go)
   * mint their own admin token for LIMITS.adminTokenTtlS (10 minutes) and
   * mint a new one a minute before it expires, so through an SDK
   * `expires_at` is at most 10 minutes away and moves forward on its own: it
   * says nothing about how long the SDK's key keeps working. Show it as "this
   * token expires", not "your key expires"; to tell whether a key still
   * works, call whoami again (401 `invalid_token` once it is revoked).
   */
  expires_at: IsoTime;
}

export interface WhoamiProject {
  id: string;
  org_id: string;
  slug: string;
  name: string;
}

export interface WhoamiCloud {
  id: string;
  name: string;
  /** The grant's manage: the token may deploy, scale, upgrade and tear the cloud down. */
  manage: boolean;
}

// POST /v1/cli/tokens  (session): a personal token for the CLI
export interface CliTokenCreateRequest {
  /** e.g. "laptop". */
  name: string;
  /** Default 90, at most 365. */
  ttl_days?: number;
}

export interface CliTokenCreateResponse {
  /** `pat_...` id of the token. */
  id: string;
  name: string;
  /** `wvp_...`; shown once. */
  token: string;
  expires_at: IsoTime;
}

// POST /v1/waitlist  (public, Turnstile)
export interface WaitlistRequest {
  email: string;
  company?: string;
  /** Free text, at most 2000 characters. */
  use_case?: string;
  turnstile_token: string;
}

export interface WaitlistResponse {
  ok: true;
}

export interface WaitlistEntry {
  id: string;
  email: string;
  company: string | null;
  use_case: string | null;
  /** From Cloudflare's request.cf.country. */
  ip_country: string | null;
  created_at: IsoTime;
}

// GET /v1/admin/waitlist  (session, staff) -> List<WaitlistEntry>

// POST /v1/admin/invites  (session, staff)
export interface InviteCreateRequest {
  /** How many codes; default 1, at most 50. */
  count?: number;
  /** Join an existing org instead of creating one. */
  org_id?: string;
  /** Default 14. */
  expires_in_days?: number;
  /** Mark these waitlist entries as invited (informational). */
  waitlist_ids?: string[];
}

export interface Invite {
  code: string;
  created_by: string;
  org_id: string | null;
  used_by: string | null;
  used_at: IsoTime | null;
  expires_at: IsoTime;
}

export interface InviteCreateResponse {
  invites: Invite[];
}

// POST /v1/admin/bootstrap  (public; only while there are no users, and only
// with header X-Wavey-Bootstrap equal to the Worker secret BOOTSTRAP_TOKEN).
// Creates the first staff user, their org, and invite codes.
export const BOOTSTRAP_HEADER = 'X-Wavey-Bootstrap';

export interface AdminBootstrapRequest {
  email: string;
  /** At least MIN_PASSWORD_LENGTH characters. */
  password: string;
  name?: string;
  org_name?: string;
  /** Invite codes to make as well; default 1, at most 50. */
  invite_count?: number;
}

export interface AdminBootstrapResponse {
  user: User;
  orgs: OrgMembership[];
  invites: Invite[];
}
