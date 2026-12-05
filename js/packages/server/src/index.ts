// @wavey/server-sdk: the server side of Wavey (wavey.io), powered by Needletail.
// Runs on Node 20+, Workers, Deno and Bun: WebCrypto and fetch only.

export { AccessToken, TokenVerifier, type AccessTokenOptions, type GrantInput } from './access-token';
export { WebhookReceiver } from './webhook-receiver';
export { Transport, paginate, collect, type ClientOptions, type CallInit, type FetchLike } from './transport';
export { WaveyApiError, isNoRouteApiError, problems, type ClientErrorCode } from './errors';
export { parseDuration } from './duration';
export { resolveUrl, readEnv } from './env';
export { BaseClient, transportFrom, type ClientArgs } from './clients/base';
export { ProjectClient } from './clients/project';
export { StreamClient, type StreamCreateOptions } from './clients/stream';
export { CloudClient, type CloudStatus, type WaitOptions, type TailOptions } from './clients/cloud';
export { UsageClient } from './clients/usage';
export { WebhookClient } from './clients/webhook';
export { AgentClient } from './clients/agent';
export type { Agent, AgentBusyCloud, AgentRevokeResponse, AgentRevokeCancelledJob } from '@wavey/protocol';
export { WaveyApi } from './wavey-api';
export { JwtError, type AccessTokenClaims, type Grants, type WebhookEvent, type WebhookEventName } from '@wavey/protocol';
export { errorProblems, isWatchdogLimitDetails, type WatchdogLimitDetails } from '@wavey/protocol';
export { beyondAgentDeployLimit, isAgentWatchdogLimitDetails, type AgentWatchdogLimitDetails } from '@wavey/protocol';
export type { CloudDeployCheckResponse, DeployCheckStream, WhoamiResponse, WhoamiProject, WhoamiCloud } from '@wavey/protocol';
export { isNoRouteError, isNoRouteResponse, type NoRouteDetails } from '@wavey/protocol';
export { isLinodeConnectionRevokedDetails, type LinodeConnectionRevokedDetails, type LinodeConnectionAgent, type LinodeConnectionUnusableReason } from '@wavey/protocol';
export { isLinodeConnectionUnusableDetails, type LinodeConnectionUnusableDetails } from '@wavey/protocol';
export {
  isAgentGoneDetails,
  LAB_SHARED_TAGS,
  type AgentGoneDetails,
  type AgentGoneNextAction,
  type AgentGoneReason,
  type MarkDownBy,
  type CloudMarkDownInfo,
  type CloudMarkDownResponse,
  type CloudCleanup,
  type CloudCleanupStep,
  type CloudCleanupStepKind,
} from '@wavey/protocol';

export const PACKAGE_NAME = '@wavey/server-sdk';
export const VERSION = '0.0.0';
