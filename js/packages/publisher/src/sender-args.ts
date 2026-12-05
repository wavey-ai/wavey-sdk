// Builds the command line of the mesh kit's native AEP1 sender,
// `aep1-48k-probe send` (av-contrib). Flags as of av-contrib 219c6b5:
//
//   --target HOST:PORT  --duration-seconds N  [--session-id NS]
//   --payload flac|pcm|opus  --epoch-samples N  --opus-bitrate BPS
//   --channels N  --group-id N  (--signal decorrelated|noise|sine | --pcm-s24le-file PATH)
//   --repair-percent N  --min-repair-symbols N
//
// The sender prints one JSON report (schema needletail.aep1-48k-probe.send.v3)
// on stdout when it ends, including when stopped by SIGTERM or SIGINT.

import type { Codec } from '@wavey/protocol';

export type SenderPayload = 'flac' | 'pcm' | 'opus';
export type SyntheticSignal = 'decorrelated' | 'noise' | 'sine';

/** Opus Custom frames (1, 1.33, 1.5 ms) and standard Opus frames (2.5 to 20 ms) the sender accepts. */
export const OPUS_CUSTOM_FRAMES = [48, 64, 72] as const;
export const OPUS_STANDARD_FRAMES = [120, 240, 480, 960] as const;
export const MIN_FLAC_EPOCH = 32;
export const MIN_PCM_EPOCH = 12;
export const MAX_EPOCH = 48_000;
export const OPUS_BITRATE_RANGE = [6_000, 512_000] as const;
/** The sender's own default: the low-latency lane's 320 kb/s CBR. */
export const DEFAULT_OPUS_BITRATE = 320_000;

export interface SenderTarget {
  host: string;
  port: number;
}

export type SenderSource = { kind: 'synthetic'; signal: SyntheticSignal } | { kind: 'pcm-s24le'; path: string };

export interface SenderPlan {
  target: SenderTarget;
  payload: SenderPayload;
  epochSamples: number;
  /** Opus payloads only. */
  opusBitrate?: number;
  channels: number;
  groupId: number;
  durationS: number;
  source: SenderSource;
  repairPercent?: number;
  minRepairSymbols?: number;
  /** Origin clock in Unix ns; the sender defaults to one second ahead. */
  sessionId?: bigint;
  /** Signed 56-byte NTL1 capability ticket (75-char base64url) for ingest auth. */
  edgeTicket?: string;
}

export function payloadFor(codec: Codec): SenderPayload {
  switch (codec) {
    case 'opus':
    case 'opus-custom':
      return 'opus';
    case 'flac':
      return 'flac';
    case 'pcm':
      return 'pcm';
  }
}

/** Why the epoch cannot be sent for this codec, or null when it can. */
export function epochProblem(codec: Codec, samples: number): string | null {
  if (!Number.isInteger(samples)) return `frame samples must be an integer, got ${samples}`;
  switch (codec) {
    case 'opus-custom':
      return (OPUS_CUSTOM_FRAMES as readonly number[]).includes(samples)
        ? null
        : `opus-custom takes ${OPUS_CUSTOM_FRAMES.join(', ')} samples per frame (1, 1.33 or 1.5 ms), got ${samples}`;
    case 'opus':
      return (OPUS_STANDARD_FRAMES as readonly number[]).includes(samples)
        ? null
        : `opus takes ${OPUS_STANDARD_FRAMES.join(', ')} samples per frame (2.5 to 20 ms), got ${samples}`;
    case 'flac':
      return samples >= MIN_FLAC_EPOCH && samples <= MAX_EPOCH ? null : `flac takes ${MIN_FLAC_EPOCH} to ${MAX_EPOCH} samples per epoch, got ${samples}`;
    case 'pcm':
      return samples >= MIN_PCM_EPOCH && samples <= MAX_EPOCH ? null : `pcm takes ${MIN_PCM_EPOCH} to ${MAX_EPOCH} samples per epoch, got ${samples}`;
  }
}

/** Default samples per epoch for a codec when neither the caller nor the API names one. */
export function defaultEpochSamples(codec: Codec): number {
  return codec === 'opus' ? 480 : 48;
}

export function formatTarget(t: SenderTarget): string {
  return t.host.includes(':') && !t.host.startsWith('[') ? `[${t.host}]:${t.port}` : `${t.host}:${t.port}`;
}

/** Checks the plan and returns the sender's argv (after the binary). Throws RangeError on a bad plan. */
export function senderArgs(plan: SenderPlan): string[] {
  if (!Number.isInteger(plan.target.port) || plan.target.port < 1 || plan.target.port > 65_535) {
    throw new RangeError(`bad ingest port ${plan.target.port}`);
  }
  if (!plan.target.host) throw new RangeError('ingest host is empty');
  if (!Number.isInteger(plan.groupId) || plan.groupId < 0 || plan.groupId > 65_535) throw new RangeError(`group id must be 0..65535, got ${plan.groupId}`);
  if (!Number.isInteger(plan.durationS) || plan.durationS <= 0) throw new RangeError(`duration must be a positive whole number of seconds`);
  if (!Number.isInteger(plan.channels) || plan.channels < 1 || plan.channels > 64) throw new RangeError(`channels must be 1..64`);
  const args = [
    'send',
    '--target',
    formatTarget(plan.target),
    '--duration-seconds',
    String(plan.durationS),
    '--payload',
    plan.payload,
    '--epoch-samples',
    String(plan.epochSamples),
    '--channels',
    String(plan.channels),
    '--group-id',
    String(plan.groupId),
  ];
  if (plan.payload === 'opus') {
    const rate = plan.opusBitrate ?? DEFAULT_OPUS_BITRATE;
    if (!Number.isInteger(rate) || rate < OPUS_BITRATE_RANGE[0] || rate > OPUS_BITRATE_RANGE[1]) {
      throw new RangeError(`opus bitrate must be ${OPUS_BITRATE_RANGE[0]}..${OPUS_BITRATE_RANGE[1]} b/s, got ${rate}`);
    }
    args.push('--opus-bitrate', String(rate));
  } else if (plan.opusBitrate !== undefined) {
    throw new RangeError(`a bitrate applies to opus only (${plan.payload} is lossless)`);
  }
  if (plan.source.kind === 'synthetic') args.push('--signal', plan.source.signal);
  else args.push('--pcm-s24le-file', plan.source.path);
  if (plan.repairPercent !== undefined) args.push('--repair-percent', String(plan.repairPercent));
  if (plan.minRepairSymbols !== undefined) args.push('--min-repair-symbols', String(plan.minRepairSymbols));
  if (plan.sessionId !== undefined) args.push('--session-id', plan.sessionId.toString());
  if (plan.edgeTicket) args.push('--edge-ticket', plan.edgeTicket);
  return args;
}
