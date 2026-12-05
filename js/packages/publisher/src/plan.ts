// From the API's publish answer and the caller's options to a sender plan.

import type { Codec, IngestTarget, PublishResponse } from '@wavey/protocol';
import { groupIdForMesh } from '@wavey/protocol';
import { defaultEpochSamples, epochProblem, payloadFor, type SenderPlan, type SenderSource } from './sender-args';

export interface PlanOptions {
  codec?: Codec;
  frameSamples?: number;
  bitrate?: number;
  groupId?: number;
  repairPercent?: number;
}

export class PublishPlanError extends Error {
  override readonly name = 'PublishPlanError';
}

/**
 * The AEP1 group id for the stream: the contributor publishes group g of a codec
 * as mesh stream 2001 + format offset + g (@wavey/protocol meshStreamIdFor), so
 * the group follows from the mesh id and the codec; else the caller's.
 */
export function groupIdFor(meshStreamId: string, codec: Codec, explicit?: number): number {
  if (explicit !== undefined) return explicit;
  const g = groupIdForMesh(codec, meshStreamId);
  if (g !== null) return g;
  throw new PublishPlanError(
    `the stream's mesh id "${meshStreamId}" is not a ${codec} group of this kit (2001 + offset + group); pass groupId`,
  );
}

/** The ingest to send to: the primary, else the first listed. */
export function pickIngest(ingest: IngestTarget[]): IngestTarget {
  const t = ingest.find((i) => i.role === 'primary') ?? ingest[0];
  if (!t) throw new PublishPlanError('the API returned no ingest target');
  if (t.proto !== 'aep1-udp') throw new PublishPlanError(`unsupported ingest protocol ${t.proto}`);
  return t;
}

export function buildSenderPlan(session: PublishResponse, opts: PlanOptions, source: SenderSource, durationS: number): SenderPlan {
  const codec = opts.codec ?? session.codec;
  if (opts.codec && opts.codec !== session.codec) {
    throw new PublishPlanError(`stream ${session.stream.name} is ${session.codec}, not ${opts.codec}`);
  }
  const fromApi = session.epoch_samples > 0 && epochProblem(codec, session.epoch_samples) === null ? session.epoch_samples : undefined;
  const epochSamples = opts.frameSamples ?? fromApi ?? defaultEpochSamples(codec);
  const problem = epochProblem(codec, epochSamples);
  if (problem) throw new PublishPlanError(problem);
  const payload = payloadFor(codec);
  const streamBitrate = session.stream.bitrate > 0 ? session.stream.bitrate : undefined;
  const opusBitrate = payload === 'opus' ? (opts.bitrate ?? streamBitrate) : undefined;
  if (payload !== 'opus' && opts.bitrate !== undefined) throw new PublishPlanError(`bitrate applies to opus only (${codec} is lossless)`);
  const target = pickIngest(session.ingest);
  return {
    target: { host: target.host, port: target.port },
    payload,
    epochSamples,
    ...(opusBitrate !== undefined ? { opusBitrate } : {}),
    channels: session.stream.channels,
    groupId: groupIdFor(session.mesh_stream_id, codec, opts.groupId),
    durationS,
    source,
    ...(opts.repairPercent !== undefined ? { repairPercent: opts.repairPercent } : {}),
    ...(session.edge_ticket ? { edgeTicket: session.edge_ticket } : {}),
  };
}
