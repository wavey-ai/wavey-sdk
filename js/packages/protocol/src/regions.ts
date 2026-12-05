// Linode regions Wavey deploys into, and the dedicated-CPU plans it may use.
// Owner rule (21 Nov 2026): dedicated CPU only, never g6-nanode-* or
// g6-standard-*. Smallest node g6-dedicated-2; the contributor runs alone on
// g6-dedicated-4.

export interface RegionInfo {
  /** Linode region id. */
  id: string;
  /** Site/city slug used in node names and tags (`needletail-site:<site>`). */
  site: string;
  city: string;
  country: string;
  display: string;
  lat: number;
  lon: number;
  /** Known capacity caveats, shown in the deploy page. */
  note?: string;
}

export const REGIONS = [
  { id: 'gb-lon', site: 'london', city: 'London', country: 'GB', display: 'London, UK', lat: 51.5072, lon: -0.1276 },
  { id: 'us-east', site: 'newark', city: 'Newark', country: 'US', display: 'Newark, NJ, US', lat: 40.7357, lon: -74.1724 },
  { id: 'ap-northeast', site: 'tokyo', city: 'Tokyo', country: 'JP', display: 'Tokyo, JP', lat: 35.6762, lon: 139.6503 },
  {
    id: 'ap-southeast',
    site: 'sydney',
    city: 'Sydney',
    country: 'AU',
    display: 'Sydney, AU',
    lat: -33.8688,
    lon: 151.2093,
    note: 'On 22 Nov 2026 Sydney had no dedicated capacity at g6-dedicated-4 and up, and refused g6-dedicated-2 part-way; deploys fall back to the other regions.',
  },
  { id: 'nl-ams', site: 'amsterdam', city: 'Amsterdam', country: 'NL', display: 'Amsterdam, NL', lat: 52.3676, lon: 4.9041 },
  { id: 'de-fra-2', site: 'frankfurt', city: 'Frankfurt', country: 'DE', display: 'Frankfurt 2, DE', lat: 50.1109, lon: 8.6821 },
  { id: 'fr-par', site: 'paris', city: 'Paris', country: 'FR', display: 'Paris, FR', lat: 48.8566, lon: 2.3522 },
  { id: 'se-sto', site: 'stockholm', city: 'Stockholm', country: 'SE', display: 'Stockholm, SE', lat: 59.3293, lon: 18.0686 },
  { id: 'it-mil', site: 'milan', city: 'Milan', country: 'IT', display: 'Milan, IT', lat: 45.4642, lon: 9.1900 },
  { id: 'es-mad', site: 'madrid', city: 'Madrid', country: 'ES', display: 'Madrid, ES', lat: 40.4168, lon: -3.7038 },
  { id: 'us-west', site: 'fremont', city: 'Fremont', country: 'US', display: 'Fremont, CA, US', lat: 37.5485, lon: -121.9886 },
  { id: 'us-lax', site: 'los-angeles', city: 'Los Angeles', country: 'US', display: 'Los Angeles, CA, US', lat: 34.0522, lon: -118.2437 },
  { id: 'us-ord', site: 'chicago', city: 'Chicago', country: 'US', display: 'Chicago, IL, US', lat: 41.8781, lon: -87.6298 },
  { id: 'us-mia', site: 'miami', city: 'Miami', country: 'US', display: 'Miami, FL, US', lat: 25.7617, lon: -80.1918 },
  { id: 'us-central', site: 'dallas', city: 'Dallas', country: 'US', display: 'Dallas, TX, US', lat: 32.7767, lon: -96.7970 },
  { id: 'us-sea', site: 'seattle', city: 'Seattle', country: 'US', display: 'Seattle, WA, US', lat: 47.6062, lon: -122.3321 },
  { id: 'ca-central', site: 'toronto', city: 'Toronto', country: 'CA', display: 'Toronto, ON, CA', lat: 43.6532, lon: -79.3832 },
  { id: 'ap-south', site: 'singapore', city: 'Singapore', country: 'SG', display: 'Singapore, SG', lat: 1.3521, lon: 103.8198 },
  { id: 'ap-west', site: 'mumbai', city: 'Mumbai', country: 'IN', display: 'Mumbai, IN', lat: 19.076, lon: 72.8777 },
  { id: 'br-gru', site: 'saopaulo', city: 'São Paulo', country: 'BR', display: 'São Paulo, BR', lat: -23.5505, lon: -46.6333 },
] as const satisfies readonly RegionInfo[];

export type RegionId = (typeof REGIONS)[number]['id'];

const BY_ID: ReadonlyMap<string, RegionInfo> = new Map(REGIONS.map((r) => [r.id, r]));

export function isRegionId(value: unknown): value is RegionId {
  return typeof value === 'string' && BY_ID.has(value);
}

export function regionInfo(id: string): RegionInfo | undefined {
  return BY_ID.get(id);
}

/** Great-circle distance in km (haversine, mean Earth radius). */
export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Regions sorted nearest first from a point (e.g. Cloudflare's request.cf). */
export function regionsByDistance(lat: number, lon: number, among: readonly string[] = REGIONS.map((r) => r.id)): { region: string; distance_km: number }[] {
  return among
    .map((id) => {
      const r = BY_ID.get(id);
      return r ? { region: id, distance_km: Math.round(distanceKm(lat, lon, r.lat, r.lon)) } : null;
    })
    .filter((x): x is { region: string; distance_km: number } => x !== null)
    .sort((a, b) => a.distance_km - b.distance_km);
}

// ---- plans ----

export interface PlanInfo {
  id: string;
  vcpus: number;
  memory_gb: number;
  /** USD per hour, Linode list price (core regions), Nov 2026. */
  hourly_usd: number;
  monthly_usd: number;
  /** Transfer each instance adds to the account pool, TB per month. */
  transfer_tb: number;
}

/** Dedicated CPU plans. Overage beyond the pooled transfer: $0.005 per GB. */
export const DEDICATED_PLANS = [
  { id: 'g6-dedicated-2', vcpus: 2, memory_gb: 4, hourly_usd: 0.054, monthly_usd: 36, transfer_tb: 4 },
  { id: 'g6-dedicated-4', vcpus: 4, memory_gb: 8, hourly_usd: 0.108, monthly_usd: 72, transfer_tb: 5 },
  { id: 'g6-dedicated-8', vcpus: 8, memory_gb: 16, hourly_usd: 0.216, monthly_usd: 144, transfer_tb: 6 },
  { id: 'g6-dedicated-16', vcpus: 16, memory_gb: 32, hourly_usd: 0.432, monthly_usd: 288, transfer_tb: 7 },
  { id: 'g6-dedicated-32', vcpus: 32, memory_gb: 64, hourly_usd: 0.864, monthly_usd: 576, transfer_tb: 8 },
] as const satisfies readonly PlanInfo[];

export type DedicatedPlanId = (typeof DEDICATED_PLANS)[number]['id'];

export const TRANSFER_OVERAGE_USD_PER_GB = 0.005;
/** Smallest node: edges, forwarders, distributors. */
export const MIN_PLAN: DedicatedPlanId = 'g6-dedicated-2';
/** The contributor runs alone on this plan. */
export const CONTRIBUTOR_PLAN: DedicatedPlanId = 'g6-dedicated-4';

const PLAN_BY_ID: ReadonlyMap<string, PlanInfo> = new Map(DEDICATED_PLANS.map((p) => [p.id, p]));

/**
 * The plan guard: true only for the dedicated plans in DEDICATED_PLANS.
 * Shared-CPU plans (g6-nanode-*, g6-standard-*) and anything unknown are refused.
 */
export function isDedicatedPlan(value: unknown): value is DedicatedPlanId {
  return typeof value === 'string' && PLAN_BY_ID.has(value);
}

export function assertDedicatedPlan(value: unknown): asserts value is DedicatedPlanId {
  if (!isDedicatedPlan(value)) {
    throw new Error(`plan ${String(value)} is not allowed: Wavey uses dedicated CPU plans only (${DEDICATED_PLANS.map((p) => p.id).join(', ')})`);
  }
}

export function planInfo(id: string): PlanInfo | undefined {
  return PLAN_BY_ID.get(id);
}
