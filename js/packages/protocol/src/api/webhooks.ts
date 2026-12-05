// Webhook endpoints and their delivery log. Event payloads and signing are
// in ../webhook.ts.

import type { WebhookEventName } from '../webhook';
import type { IsoTime } from './common';

export interface WebhookEndpoint {
  id: string;
  project_id: string;
  url: string;
  /** The API key whose secret signs deliveries. */
  key_id: string;
  /** Empty = every event. */
  events: WebhookEventName[];
  enabled: boolean;
  created_at: IsoTime;
}

// GET /v1/projects/{project}/webhooks -> List<WebhookEndpoint>
// POST /v1/projects/{project}/webhooks
export interface WebhookCreateRequest {
  /** https only (http allowed for localhost in development). */
  url: string;
  key_id: string;
  events?: WebhookEventName[];
  enabled?: boolean;
}

// DELETE /v1/projects/{project}/webhooks/{webhook} -> Deleted

// POST /v1/projects/{project}/webhooks/{webhook}/test  (sends a signed `alert` event with code "test")
export interface WebhookTestResponse {
  delivery_id: string;
  /** Receiver's HTTP status; null on connection error or timeout. */
  status: number | null;
  error: string | null;
  duration_ms: number;
}

export type DeliveryStatus = 'pending' | 'delivered' | 'retrying' | 'failed';

export interface WebhookDelivery {
  id: string;
  webhook_id: string;
  event_id: string;
  event: WebhookEventName;
  status: DeliveryStatus;
  attempts: number;
  next_attempt_at: IsoTime | null;
  last_status: number | null;
  last_error: string | null;
  created_at: IsoTime;
}

// GET /v1/projects/{project}/webhooks/{webhook}/deliveries -> List<WebhookDelivery>
