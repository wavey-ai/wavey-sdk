import { AgentClient } from './clients/agent';
import { CloudClient } from './clients/cloud';
import { ProjectClient } from './clients/project';
import { StreamClient } from './clients/stream';
import { UsageClient } from './clients/usage';
import { WebhookClient } from './clients/webhook';
import { transportFrom, type ClientArgs } from './clients/base';
import type { Transport } from './transport';
import type { WhoamiResponse } from '@wavey/protocol';

/** All service clients over one transport (one admin token cache). */
export class WaveyApi {
  readonly transport: Transport;
  readonly projects: ProjectClient;
  readonly streams: StreamClient;
  readonly clouds: CloudClient;
  readonly usage: UsageClient;
  readonly webhooks: WebhookClient;
  /** Agents (a user login only: `GET /v1/agents/...` refuses API keys). */
  readonly agents: AgentClient;

  constructor(...args: ClientArgs) {
    this.transport = transportFrom(...args);
    this.projects = new ProjectClient(this.transport);
    this.streams = new StreamClient(this.transport);
    this.clouds = new CloudClient(this.transport);
    this.usage = new UsageClient(this.transport);
    this.webhooks = new WebhookClient(this.transport);
    this.agents = new AgentClient(this.transport);
  }

  /**
   * What these credentials are (wave 8, `GET /v1/whoami`): for an admin
   * token (an API key's, or a token you pass) its project, grants, cloud
   * (a token limited to one cloud) and expiry; for a user login, the user.
   * `expires_at` is the token's expiry, never the API key's: a key has no
   * expiry, and with a key the SDK mints a 10-minute admin token that it
   * renews on its own (wave 9, documented). Never a secret. An older API
   * rejects with 404 (`isNoRouteError`).
   */
  async whoami(): Promise<WhoamiResponse> {
    return this.transport.call('whoami', {});
  }
}
