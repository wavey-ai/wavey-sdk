// The sender's end-of-run JSON report (schema needletail.aep1-48k-probe.send.v3),
// the fields Wavey reads from it.

export interface Percentiles {
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

export interface SenderReport {
  schema: string;
  payload: string;
  session_id: number;
  group_id: number;
  channels: number;
  epoch_samples: number;
  epochs: number;
  source_datagrams: number;
  repair_datagrams: number;
  wire_bytes: number;
  elapsed_ms: number;
  stopped_by_signal: boolean;
  send_lateness_ms?: Percentiles;
  encode_ms?: Percentiles;
}

const REQUIRED_NUMBERS = ['epochs', 'source_datagrams', 'repair_datagrams', 'wire_bytes', 'elapsed_ms'] as const;

/** Parses the sender's stdout; null when it holds no report (e.g. the sender failed to start). */
export function parseSenderReport(stdout: string): SenderReport | null {
  const start = stdout.indexOf('{');
  const end = stdout.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let value: unknown;
  try {
    value = JSON.parse(stdout.slice(start, end + 1));
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const r = value as Record<string, unknown>;
  if (typeof r['schema'] !== 'string' || !r['schema'].startsWith('needletail.aep1-48k-probe.send')) return null;
  for (const k of REQUIRED_NUMBERS) if (typeof r[k] !== 'number') return null;
  return value as SenderReport;
}
