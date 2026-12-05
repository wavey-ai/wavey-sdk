// Projects, API keys and dashboard-minted access tokens.

import type { AccessTokenClaims, Grants } from '../token';
import type { IsoTime } from './common';

export interface Project {
  id: string;
  org_id: string;
  name: string;
  slug: string;
  /** Default region for new clouds and listener routing hints. */
  region_hint: string | null;
  /** The URL SDKs connect to (`WAVEY_URL`), e.g. "https://api.wavey.io". */
  url: string;
  created_at: IsoTime;
}

// GET /v1/projects -> List<Project>
// POST /v1/projects
export interface ProjectCreateRequest {
  name: string;
  /** Derived from the name when omitted. */
  slug?: string;
  region_hint?: string;
  /** Defaults to the caller's only org; required when they have several. */
  org_id?: string;
}

// GET /v1/projects/{project} -> Project
// PATCH /v1/projects/{project}
export interface ProjectUpdateRequest {
  name?: string;
  region_hint?: string | null;
}

// DELETE /v1/projects/{project} -> Deleted (refused with conflict while a cloud is running)

export interface ApiKey {
  /** `WK...`; public. */
  id: string;
  project_id: string;
  name: string;
  created_by: string;
  created_at: IsoTime;
  revoked_at: IsoTime | null;
  last_used_at: IsoTime | null;
}

// GET /v1/projects/{project}/keys -> List<ApiKey>
// POST /v1/projects/{project}/keys
export interface ApiKeyCreateRequest {
  name: string;
}

export interface ApiKeyCreateResponse {
  key: ApiKey;
  /** 43 chars base64url; shown once, never again. */
  secret: string;
}

// DELETE /v1/projects/{project}/keys/{key} -> Deleted (revokes; tokens it signed stop verifying)

// POST /v1/projects/{project}/tokens  (dashboard token generator, for testing)
export interface TokenCreateRequest {
  /** Which key signs it; default the project's newest active key. */
  key_id?: string;
  identity: string;
  name?: string;
  metadata?: string;
  /** Default 6 h, at most 24 h. */
  ttl_s?: number;
  grants: Grants;
}

export interface TokenCreateResponse {
  token: string;
  claims: AccessTokenClaims;
  expires_at: IsoTime;
}
