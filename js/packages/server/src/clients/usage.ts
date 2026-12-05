import type { UsageQuery, UsageResponse } from '@wavey/protocol';
import { BaseClient } from './base';

/**
 * Usage in listener-minutes, publish-minutes and GB out. The cost estimate
 * uses placeholder rates until Wavey's prices are set (`rates.final` is false).
 */
export class UsageClient extends BaseClient {
  async get(query: UsageQuery = {}, project?: string): Promise<UsageResponse> {
    return this.transport.call('usageGet', { project: await this.project(project) }, { query });
  }
}
