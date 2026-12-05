// @wavey/publisher: publish a stream to Wavey (wavey.io) from Node, through
// the Needletail mesh kit's native AEP1 sender. A browser publisher
// (WebTransport to a contributor ingest) is later work.

export { publish, resolveSender, renewDelayMs, Publication, SENDER_ENV, DEFAULT_SENDER, SEGMENT_S } from './publish';
export type { PublishOptions, PublisherStats, PublicationState, PublicationEvents } from './publish';
export {
  senderArgs,
  payloadFor,
  epochProblem,
  defaultEpochSamples,
  formatTarget,
  OPUS_CUSTOM_FRAMES,
  OPUS_STANDARD_FRAMES,
  DEFAULT_OPUS_BITRATE,
} from './sender-args';
export type { SenderPlan, SenderPayload, SenderSource, SenderTarget, SyntheticSignal } from './sender-args';
export { buildSenderPlan, groupIdFor, pickIngest, PublishPlanError, type PlanOptions } from './plan';
export { requestPublish, PublishApiError, type FetchLike } from './session';
export { prepareSource, SourceError, type SourceKind, type PreparedSource } from './source';
export { SenderSupervisor, backoffDelay, type BackoffOptions, type SenderExit } from './supervisor';
export { parseSenderReport, type SenderReport } from './report';
export { wavToS24le, readWav, WavError, type WavInfo } from './wav';

export const PACKAGE_NAME = '@wavey/publisher';
