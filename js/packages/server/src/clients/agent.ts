import type { Agent, AgentRevokeResponse, List, ListQuery } from '@wavey/protocol';
import { BaseClient } from './base';

/**
 * The agents that run your clouds (wavey-agent, or a Wavey-managed one).
 * `GET /v1/agents/...` and the revoke need a user login (a personal access
 * token, `token`), not an API key: with API keys the API refuses them. A
 * cloud carries its agent's watchdog limit itself
 * (`Cloud.agent_max_watchdog_hours`).
 */
export class AgentClient extends BaseClient {
  /**
   * The agents of the orgs you belong to, newest first (wave 10 in the SDK):
   * each with `busy_clouds` (the clouds that stop a revoke, each with its
   * `linode_connection_id`) and `may_force_revoke` (whether you may revoke
   * it with `force`). Pages with `limit` and `cursor`.
   */
  async list(query: ListQuery = {}): Promise<List<Agent>> {
    return this.transport.call('agentList', {}, { query });
  }

  /** One agent by id, with the kits it has and its reported limits (e.g. `max_watchdog_hours`). */
  async get(id: string): Promise<Agent> {
    return this.transport.call('agentGet', { agent: id });
  }

  /**
   * Revokes the agent (wave 10 in the SDK; org owners and admins). Refused
   * (409 `cloud_busy`) while it runs a cloud that is deployed or keeps a
   * run; `{ force: true }` revokes anyway, for Wavey staff and for your own
   * byo agent when none of those clouds is on a Wavey-managed Linode
   * connection (`Agent.may_force_revoke`). No job then runs on its clouds:
   * see `clouds.markDownInfo`. The answer lists the jobs still queued that
   * were cancelled: `cancelled_jobs` (ids) and `cancelled_jobs_detail`
   * (each with its kind and cloud).
   */
  async revoke(id: string, opts: { force?: boolean } = {}): Promise<AgentRevokeResponse> {
    return this.transport.call('agentRevoke', { agent: id }, opts.force ? { query: { force: true } } : {});
  }
}
