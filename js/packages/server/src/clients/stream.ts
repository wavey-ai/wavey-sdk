import type {
  Codec,
  Deleted,
  List,
  ListQuery,
  Stream,
  StreamCreateRequest,
  StreamListenersQuery,
  StreamListenersResponse,
  StreamMetricsQuery,
  StreamMetricsResponse,
  StreamUpdateRequest,
} from '@wavey/protocol';
import { BaseClient } from './base';

export interface StreamCreateOptions extends Omit<StreamCreateRequest, 'name'> {
  codec?: Codec;
}

/** Streams: one publisher, many listeners. `stream` arguments take the id or the name. */
export class StreamClient extends BaseClient {
  async list(query: ListQuery & { status?: Stream['status']; cloud_id?: string } = {}, project?: string): Promise<List<Stream>> {
    return this.transport.call('streamList', { project: await this.project(project) }, { query });
  }

  async create(name: string, options: StreamCreateOptions = {}, project?: string): Promise<Stream> {
    return this.transport.call('streamCreate', { project: await this.project(project) }, { body: { ...options, name } });
  }

  async get(stream: string, project?: string): Promise<Stream> {
    return this.transport.call('streamGet', { project: await this.project(project), stream });
  }

  async update(stream: string, req: StreamUpdateRequest, project?: string): Promise<Stream> {
    return this.transport.call('streamUpdate', { project: await this.project(project), stream }, { body: req });
  }

  async delete(stream: string, project?: string): Promise<Deleted> {
    return this.transport.call('streamDelete', { project: await this.project(project), stream });
  }

  async listeners(stream: string, query: StreamListenersQuery = {}, project?: string): Promise<StreamListenersResponse> {
    return this.transport.call('streamListeners', { project: await this.project(project), stream }, { query });
  }

  /**
   * The stream's own listener series (listeners, p50, p99, loss,
   * first_audio) for the last 30 minutes, on your cloud or Wavey Cloud.
   */
  async metrics(stream: string, query: StreamMetricsQuery = {}, project?: string): Promise<StreamMetricsResponse> {
    return this.transport.call('streamMetrics', { project: await this.project(project), stream }, { query });
  }
}
