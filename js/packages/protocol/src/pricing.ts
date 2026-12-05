// Usage units and PLACEHOLDER rates.
//
// THE RATES BELOW ARE NOT PRICES. The owner sets Wavey's prices; until then
// these numbers exist only so the dashboard and API can show an "estimated
// cost" column that is clearly labelled as a placeholder. No payments are
// taken. Every surface that shows a cost must also show PRICING_NOTICE.
//
// Units are chosen to be comparable with what real-time media services bill:
//   listener-minute  ~ a subscriber's connection minute
//   publish-minute   ~ a publisher's connection minute / ingest minute
//   GB out           ~ downstream data transfer
// Metering: per second, summed per project, region and day, then shown in
// minutes; bytes out in decimal GB (1e9 bytes).

export const USAGE_UNITS = {
  listener_minutes: {
    label: 'Listener-minutes',
    description: 'One listener connected to one stream for one minute, on any lane.',
    compares_to: 'a subscriber connection minute on a per-participant-minute plan',
  },
  publish_minutes: {
    label: 'Publish-minutes',
    description: 'One publisher sending one stream (all renditions) for one minute.',
    compares_to: 'a publisher connection minute, or an ingest minute',
  },
  gb_out: {
    label: 'GB out',
    description: 'Media bytes sent from edges to listeners, in decimal GB.',
    compares_to: 'downstream data transfer',
  },
} as const;

export type UsageUnit = keyof typeof USAGE_UNITS;

export interface PricingRates {
  listener_minute_usd: number;
  publish_minute_usd: number;
  gb_out_usd: number;
  /** Always false until the owner sets prices. */
  final: boolean;
  /** Shown next to any figure computed from these rates. */
  notice: string;
}

export const PRICING_IS_PLACEHOLDER = true;

export const PRICING_NOTICE = 'Placeholder rates for estimates only. Wavey prices are not set yet and no payments are taken.';

/** PLACEHOLDER. Not prices. See the file header. */
export const PLACEHOLDER_RATES: PricingRates = {
  listener_minute_usd: 0.0002,
  publish_minute_usd: 0.004,
  gb_out_usd: 0.05,
  final: false,
  notice: PRICING_NOTICE,
};

export interface UsageTotals {
  listener_minutes: number;
  publish_minutes: number;
  gb_out: number;
}

export interface CostEstimate extends UsageTotals {
  listener_usd: number;
  publish_usd: number;
  gb_out_usd: number;
  total_usd: number;
  /** True while the rates are placeholders. */
  placeholder: boolean;
}

const cents = (x: number) => Math.round(x * 100) / 100;

export function estimateCost(usage: UsageTotals, rates: PricingRates = PLACEHOLDER_RATES): CostEstimate {
  const listener_usd = usage.listener_minutes * rates.listener_minute_usd;
  const publish_usd = usage.publish_minutes * rates.publish_minute_usd;
  const gb_out_usd = usage.gb_out * rates.gb_out_usd;
  return {
    ...usage,
    listener_usd: cents(listener_usd),
    publish_usd: cents(publish_usd),
    gb_out_usd: cents(gb_out_usd),
    total_usd: cents(listener_usd + publish_usd + gb_out_usd),
    placeholder: !rates.final,
  };
}

/** Seconds to minutes, rounded to 2 decimals for display (metering stays in seconds). */
export function secondsToMinutes(seconds: number): number {
  return Math.round((seconds / 60) * 100) / 100;
}

/** Bytes to decimal GB, 3 decimals. */
export function bytesToGb(bytes: number): number {
  return Math.round((bytes / 1e9) * 1000) / 1000;
}
