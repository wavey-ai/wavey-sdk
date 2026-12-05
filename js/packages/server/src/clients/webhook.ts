import type { Deleted, List, ListQuery, WebhookCreateRequest, WebhookDelivery, WebhookEndpoint, WebhookTestResponse } from '@wavey/protocol';
import { BaseClient } from './base';

/** Webhook endpoints and their delivery log. To check deliveries on your server, use WebhookReceiver. */
export class WebhookClient extends BaseClient {
  async list(query: ListQuery = {}, project?: string): Promise<List<WebhookEndpoint>> {
    return this.transport.call('webhookList', { project: await this.project(project) }, { query });
  }

  /** `key_id` defaults to the client's own API key. */
  async create(req: Omit<WebhookCreateRequest, 'key_id'> & { key_id?: string }, project?: string): Promise<WebhookEndpoint> {
    const key_id = req.key_id ?? this.transport.apiKey;
    if (!key_id) throw new TypeError('key_id is required (the API key whose secret signs deliveries)');
    return this.transport.call('webhookCreate', { project: await this.project(project) }, { body: { ...req, key_id } });
  }

  async delete(webhook: string, project?: string): Promise<Deleted> {
    return this.transport.call('webhookDelete', { project: await this.project(project), webhook });
  }

  /** Sends a signed test event (`alert`, code "test") now and reports the receiver's answer. */
  async test(webhook: string, project?: string): Promise<WebhookTestResponse> {
    return this.transport.call('webhookTest', { project: await this.project(project), webhook });
  }

  async deliveries(webhook: string, query: ListQuery = {}, project?: string): Promise<List<WebhookDelivery>> {
    return this.transport.call('webhookDeliveries', { project: await this.project(project), webhook }, { query });
  }
}
