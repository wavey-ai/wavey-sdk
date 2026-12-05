// Shared constructor and project resolution for the service clients.
//
//   new StreamClient('https://api.wavey.io', apiKey, apiSecret)   // positional
//   new StreamClient({ apiKey, apiSecret, project: 'radio' })      // options
//   new StreamClient()                                              // WAVEY_URL, WAVEY_API_KEY, WAVEY_API_SECRET

import { WaveyApiError } from '../errors';
import { Transport, type ClientOptions } from '../transport';

export type ClientArgs = [urlOrOptions?: string | ClientOptions | Transport, apiKey?: string, apiSecret?: string, options?: ClientOptions];

export function transportFrom(...[urlOrOptions, apiKey, apiSecret, options]: ClientArgs): Transport {
  if (urlOrOptions instanceof Transport) return urlOrOptions;
  if (typeof urlOrOptions === 'string') {
    return new Transport({ ...options, url: urlOrOptions, ...(apiKey !== undefined ? { apiKey } : {}), ...(apiSecret !== undefined ? { apiSecret } : {}) });
  }
  return new Transport({ ...urlOrOptions, ...options });
}

export abstract class BaseClient {
  readonly transport: Transport;
  private projectId: Promise<string> | null = null;

  constructor(...args: ClientArgs) {
    this.transport = transportFrom(...args);
  }

  /**
   * The project to act on: the explicit argument, else the client's
   * `project` option, else the only project the credentials can see (an
   * API key belongs to exactly one project; the answer is cached). Public,
   * so callers of `transport.call` resolve projects the same way. Rejects
   * with `project_required` when the credentials see several or none.
   */
  project(explicit?: string): Promise<string> {
    if (explicit) return Promise.resolve(explicit);
    if (this.transport.project) return Promise.resolve(this.transport.project);
    this.projectId ??= this.transport.call('projectList', {}, { query: { limit: 2 } }).then(
      (list) => {
        const [first, second] = list.items;
        if (first && !second) return first.id;
        this.projectId = null;
        throw new WaveyApiError(
          'project_required',
          first ? 'these credentials see several projects: pass { project }' : 'these credentials see no project',
          0,
        );
      },
      (e: unknown) => {
        this.projectId = null;
        throw e;
      },
    );
    return this.projectId;
  }
}
