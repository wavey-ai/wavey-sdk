import type {
  ApiKey,
  ApiKeyCreateResponse,
  Deleted,
  List,
  ListQuery,
  Project,
  ProjectCreateRequest,
  ProjectUpdateRequest,
  QuotaResponse,
  TokenCreateRequest,
  TokenCreateResponse,
} from '@wavey/protocol';
import { BaseClient } from './base';

/** Projects and their API keys. Creating projects and keys needs a user (personal token or dashboard), not an API key. */
export class ProjectClient extends BaseClient {
  list(query: ListQuery = {}): Promise<List<Project>> {
    return this.transport.call('projectList', {}, { query });
  }

  async get(project?: string): Promise<Project> {
    return this.transport.call('projectGet', { project: await this.project(project) });
  }

  create(req: ProjectCreateRequest): Promise<Project> {
    return this.transport.call('projectCreate', {}, { body: req });
  }

  async update(project: string, req: ProjectUpdateRequest): Promise<Project> {
    return this.transport.call('projectUpdate', { project }, { body: req });
  }

  delete(project: string): Promise<Deleted> {
    return this.transport.call('projectDelete', { project });
  }

  async listKeys(project?: string, query: ListQuery = {}): Promise<List<ApiKey>> {
    return this.transport.call('keyList', { project: await this.project(project) }, { query });
  }

  /** The secret in the answer is shown once. */
  async createKey(name: string, project?: string): Promise<ApiKeyCreateResponse> {
    return this.transport.call('keyCreate', { project: await this.project(project) }, { body: { name } });
  }

  /** Revokes a key: tokens it signed stop verifying. */
  async revokeKey(key: string, project?: string): Promise<Deleted> {
    return this.transport.call('keyDelete', { project: await this.project(project), key });
  }

  /**
   * The project's plan, quotas and its use of them (GET .../quota), with
   * `cloud_caps`: the highest caps a non-staff user may give one of its clouds.
   * Quotas bound Wavey Cloud streams; the project's own clouds only by `cloud_caps`.
   */
  async quota(project?: string): Promise<QuotaResponse> {
    return this.transport.call('quotaGet', { project: await this.project(project) });
  }

  /** Has the API mint a token (dashboard-style, for testing). Servers normally use AccessToken locally. */
  async mintToken(req: TokenCreateRequest, project?: string): Promise<TokenCreateResponse> {
    return this.transport.call('tokenCreate', { project: await this.project(project) }, { body: req });
  }
}
