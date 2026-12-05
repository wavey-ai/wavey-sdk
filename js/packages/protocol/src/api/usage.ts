// Usage in comparable units (listener-minutes, publish-minutes, GB out) with
// a placeholder cost estimate, plus infrastructure cost for BYO clouds.

import type { CostEstimate, PricingRates } from '../pricing';

// GET /v1/projects/{project}/usage?from=&to=&group=region|day|region_day
export interface UsageQuery {
  /** YYYY-MM-DD (UTC), inclusive; default the first of this month. */
  from?: string;
  /** YYYY-MM-DD (UTC), inclusive; default today. */
  to?: string;
  /** Default 'day'. 'region_day': one row per UTC day and region (key "YYYY-MM-DD/region"). */
  group?: UsageGroup;
  cloud_id?: string;
}

/** UsageQuery.group values; any other answers 400 bad_request (details.known lists these). */
export const USAGE_GROUPS = ['day', 'region', 'region_day'] as const;
export type UsageGroup = (typeof USAGE_GROUPS)[number];

export interface UsageRow {
  /** The region id, the day (YYYY-MM-DD), or "YYYY-MM-DD/region", by `group`. */
  key: string;
  /** group=region_day only: the row's UTC day (YYYY-MM-DD) and region. */
  day?: string;
  region?: string;
  listener_minutes: number;
  publish_minutes: number;
  gb_out: number;
  /** Peak concurrent listeners in the bucket. */
  peak_listeners: number;
  estimated_usd: number;
}

export interface UsageResponse {
  project_id: string;
  from: string;
  to: string;
  /** The grouping of `rows`: the query's, or 'day' when it gave none. Always sent. */
  group: UsageGroup;
  rows: UsageRow[];
  totals: CostEstimate;
  /** The rates used; `final: false` while they are placeholders. */
  rates: PricingRates;
  /** Linode instance cost of BYO clouds over the range (billed to the customer by Linode). */
  infrastructure_usd: number | null;
}
