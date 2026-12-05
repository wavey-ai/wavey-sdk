// The endpoint table: every route of api.wavey.io with its method, path
// template, accepted credentials, and (in EndpointTypes) its query, body and
// response types. The API registers routes from this table; the SDKs, CLI,
// dashboard and agent call through it.

import type { AgentDnsDeleteRequest, AgentDnsDeleteResponse, AgentDnsResponse, AgentDnsUpsertRequest } from '../dns';
import type {
  AuthControlSnapshotWire,
  EdgeAuthRevokeRequest,
  EdgeAuthRevokeResponse,
  EdgeUsageReportRequest,
  EdgeUsageReportResponse,
} from '../edge-ticket';
import type { Job } from '../jobs';
import type { CloudLoadtestRequest } from '../loadtest';
import type {
  BillingCheckoutRequest,
  BillingCheckoutResponse,
  BillingPortalRequest,
  BillingPortalResponse,
  BillingStatusQuery,
  BillingStatusResponse,
  BillingWebhookResponse,
} from './billing';
import type { Deleted, List, ListQuery, Ok } from './common';
import type {
  AdminBootstrapRequest,
  AdminBootstrapResponse,
  CliTokenCreateRequest,
  CliTokenCreateResponse,
  AdminUserCreateRequest,
  AdminUserCreateResponse,
  InviteCreateRequest,
  InviteCreateResponse,
  LoginRequest,
  MagicLinkConsumeBody,
  MagicLinkConsumeResponse,
  MagicLinkPollBody,
  MagicLinkPollResponse,
  MagicLinkRequestBody,
  MagicLinkRequestResponse,
  ZerothExchangeRequest,
  LoginResponse,
  MeResponse,
  WhoamiResponse,
  SignupRequest,
  SignupResponse,
  WaitlistEntry,
  WaitlistRequest,
  WaitlistResponse,
} from './account';
import type {
  Agent,
  AgentEnrolRequest,
  AgentEnrolResponse,
  AgentEnrolmentCreateRequest,
  AgentEnrolmentCreateResponse,
  AgentEventsRequest,
  AgentEventsResponse,
  AgentHeartbeatRequest,
  AgentHeartbeatResponse,
  AgentJobCreateRequest,
  AgentJobCreateResponse,
  AgentJobFinishRequest,
  AgentJobFinishResponse,
  AgentJobNextQuery,
  AgentJobNextResponse,
  AgentJobProgressRequest,
  AgentJobProgressResponse,
  AgentLogsRequest,
  AgentLogsResponse,
  AgentRevokeQuery,
  AgentRevokeResponse,
  AgentTelemetryRequest,
  AgentTelemetryResponse,
} from './agents';
import type {
  AutoscaleResponse,
  AutoscaleUpdateRequest,
  AutoscaleUpdateResponse,
  CapacityResponse,
  CapacityUpdateRequest,
  CapacityUpdateResponse,
  Cloud,
  CloudCreateRequest,
  CloudUpdateRequest,
  CloudUpdateResponse,
  CloudWatchdogRequest,
  CloudDeployCheckResponse,
  CloudDeployRequest,
  CloudEvent,
  CloudJob,
  CloudJobResponse,
  CloudMarkDownInfo,
  CloudMarkDownRequest,
  CloudMarkDownResponse,
  CloudOwnerMarkDownRequest,
  CloudNode,
  CloudRegionPowerRequest,
  CloudScaleRequest,
  CloudTeardownRequest,
  CloudUpgradeRequest,
  EventsQuery,
  ProjectEvent,
  ProjectEventsQuery,
  JobsQuery,
  LiveResponse,
  LogsQuery,
  LogsResponse,
  MetricsQuery,
  MetricsResponse,
  ProjectJob,
  ProjectJobsQuery,
} from './clouds';
import type {
  AdminProject,
  BillingQuery,
  BillingResponse,
  HostedCloudCandidate,
  HostedMetricsQuery,
  HostedMetricsResponse,
  HostedRegion,
  HostedRegionPutRequest,
  HostedRegionsResponse,
  Plan,
  PlanPutRequest,
  ProjectQuotaPutRequest,
  QuotaResponse,
} from './hosted';
import type { ListenRequest, ListenResponse, ListenStatsRequest, ListenStatsResponse, PublishRequest, PublishResponse } from './media';
import type {
  ApiKey,
  ApiKeyCreateRequest,
  ApiKeyCreateResponse,
  Project,
  ProjectCreateRequest,
  ProjectUpdateRequest,
  TokenCreateRequest,
  TokenCreateResponse,
} from './projects';
import type {
  Stream,
  StreamCreateRequest,
  StreamListenersQuery,
  StreamListenersResponse,
  StreamMetricsQuery,
  StreamMetricsResponse,
  StreamUpdateRequest,
} from './streams';
import type {
  AgentLinodeVerifyRequest,
  LinodeConnection,
  LinodeConnectionCreateRequest,
  LinodeConnectionDeleteQuery,
  LinodeConnectionDeleteResponse,
  LinodeConnectionAgent,
  ManagedAgent,
} from './linode';
import type { UsageQuery, UsageResponse } from './usage';
import type { WebhookCreateRequest, WebhookDelivery, WebhookEndpoint, WebhookTestResponse } from './webhooks';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * Credentials an endpoint accepts.
 * - public: none (Turnstile where marked).
 * - session: dashboard cookie `wavey_session` (state-changing requests also check Origin).
 * - personal_token: `Authorization: Bearer wvp_...` (CLI), acting as the user.
 * - admin_token: `Authorization: Bearer <JWT>` signed with a project API secret,
 *   with grants.admin (whole project) or grants.cloud (one cloud; manage to change it).
 * - agent: `Authorization: Bearer wva_...`.
 * - enrolment_token: one-time `wve_...` in the body.
 * - listener_token / publisher_token: `Authorization: Bearer <JWT>` with a stream grant
 *   that allows listen / publish.
 * - listen_session: session_id + stats_key in the body (sendBeacon cannot set headers).
 */
export type AuthKind =
  | 'public'
  | 'session'
  | 'personal_token'
  | 'admin_token'
  | 'agent'
  | 'enrolment_token'
  | 'listener_token'
  | 'publisher_token'
  | 'listen_session';

export interface EndpointDef {
  method: HttpMethod;
  path: string;
  auth: readonly AuthKind[];
  /** Only Wavey staff (users.is_admin). */
  staff?: boolean;
  /** Requires a Turnstile token in the body. */
  turnstile?: boolean;
  /** Changes a cloud: an admin_token needs grants.admin or grants.cloud.manage. */
  manage?: boolean;
  summary: string;
}

const USER = ['session', 'personal_token'] as const;
const PROJECT = ['session', 'personal_token', 'admin_token'] as const;

const P = '/v1/projects/{project}';
const C = `${P}/clouds/{cloud}` as const;

export const ENDPOINTS = {
  // account
  signup: { method: 'POST', path: '/v1/auth/signup', auth: ['public'], turnstile: true, summary: 'Create an account with an invite code' },
  login: { method: 'POST', path: '/v1/auth/login', auth: ['public'], summary: 'Sign in; sets the session cookie' },
  zerothExchange: { method: 'POST', path: '/v1/auth/zeroth', auth: ['public'], summary: 'Sign in with Wavey ID (Zeroth OIDC PKCE); sets the session cookie' },
  magicRequest: { method: 'POST', path: '/v1/auth/magic/request', auth: ['public'], summary: 'Request a magic link and 6-digit verification code; sets the poll binding cookie' },
  magicPoll: { method: 'POST', path: '/v1/auth/magic/poll', auth: ['public'], summary: 'Poll magic-link completion or verify the 6-digit code; sets the session cookie when verified' },
  magicConsume: { method: 'POST', path: '/v1/auth/magic/consume', auth: ['public'], summary: 'Confirm an emailed magic-link token on app.wavey.io; sets the session cookie' },
  logout: { method: 'POST', path: '/v1/auth/logout', auth: ['session'], summary: 'Sign out' },
  me: { method: 'GET', path: '/v1/me', auth: USER, summary: 'The current user and orgs' },
  whoami: { method: 'GET', path: '/v1/whoami', auth: PROJECT, summary: 'What this credential is: an admin token’s project, grants, cloud and expiry, or the user (never a secret)' },
  cliTokenCreate: { method: 'POST', path: '/v1/cli/tokens', auth: ['session'], summary: 'Make a personal token for the CLI' },

  // waitlist and invites
  waitlistJoin: { method: 'POST', path: '/v1/waitlist', auth: ['public'], turnstile: true, summary: 'Join the waitlist' },
  adminInviteCreate: { method: 'POST', path: '/v1/admin/invites', auth: USER, staff: true, summary: 'Make invite codes' },
  adminWaitlistList: { method: 'GET', path: '/v1/admin/waitlist', auth: USER, staff: true, summary: 'List the waitlist' },
  adminUserCreate: { method: 'POST', path: '/v1/admin/users', auth: USER, staff: true, summary: 'Make an account from an invite (staff auth instead of Turnstile)' },
  adminBootstrap: { method: 'POST', path: '/v1/admin/bootstrap', auth: ['public'], summary: 'Create the first staff user and invites (no users yet; X-Wavey-Bootstrap header)' },

  // hosted mode (Wavey Cloud): staff side
  adminHostedRegionList: { method: 'GET', path: '/v1/admin/hosted-regions', auth: USER, staff: true, summary: 'Hosted clouds per region' },
  adminHostedRegionPut: { method: 'PUT', path: '/v1/admin/hosted-regions/{region}', auth: USER, staff: true, summary: 'Attach a running hosted cloud to a region' },
  adminHostedRegionDelete: { method: 'DELETE', path: '/v1/admin/hosted-regions/{region}', auth: USER, staff: true, summary: 'Stop placing new streams in a region' },
  adminHostedCloudList: { method: 'GET', path: '/v1/admin/hosted-clouds', auth: USER, staff: true, summary: 'Hosted clouds that can serve regions' },
  adminPlanList: { method: 'GET', path: '/v1/admin/plans', auth: USER, staff: true, summary: 'Plans and their quotas' },
  adminPlanPut: { method: 'PUT', path: '/v1/admin/plans/{plan}', auth: USER, staff: true, summary: 'Create or change a plan' },
  adminProjectList: { method: 'GET', path: '/v1/admin/projects', auth: USER, staff: true, summary: 'Every project with its plan and quotas' },
  adminProjectQuotaPut: { method: 'PUT', path: '/v1/admin/projects/{project}/quota', auth: USER, staff: true, summary: 'Set a project’s plan and quota overrides' },
  adminCloudMarkDown: { method: 'POST', path: '/v1/admin/clouds/{cloud}/mark-down', auth: USER, staff: true, summary: 'Mark a cloud down whose agent is gone and whose instances were removed by hand' },
  // hosted mode: project side
  hostedRegions: { method: 'GET', path: '/v1/hosted/regions', auth: PROJECT, summary: 'Regions open on Wavey Cloud' },
  hostedMetrics: { method: 'GET', path: `${P}/hosted/metrics`, auth: PROJECT, summary: 'Latency of the Wavey Cloud region serving the project (aggregates only)' },

  // projects
  projectList: { method: 'GET', path: '/v1/projects', auth: PROJECT, summary: 'List projects' },
  projectCreate: { method: 'POST', path: '/v1/projects', auth: USER, summary: 'Create a project' },
  projectGet: { method: 'GET', path: P, auth: PROJECT, summary: 'Get a project' },
  projectUpdate: { method: 'PATCH', path: P, auth: USER, summary: 'Update a project' },
  projectDelete: { method: 'DELETE', path: P, auth: USER, summary: 'Delete a project' },

  // keys and tokens
  keyList: { method: 'GET', path: `${P}/keys`, auth: USER, summary: 'List API keys' },
  keyCreate: { method: 'POST', path: `${P}/keys`, auth: USER, summary: 'Create an API key (secret shown once)' },
  keyDelete: { method: 'DELETE', path: `${P}/keys/{key}`, auth: USER, summary: 'Revoke an API key' },
  tokenCreate: { method: 'POST', path: `${P}/tokens`, auth: USER, summary: 'Mint an access token (testing)' },

  // streams
  streamList: { method: 'GET', path: `${P}/streams`, auth: PROJECT, summary: 'List streams' },
  streamCreate: { method: 'POST', path: `${P}/streams`, auth: PROJECT, summary: 'Create a stream' },
  streamGet: { method: 'GET', path: `${P}/streams/{stream}`, auth: PROJECT, summary: 'Get a stream (by id or name)' },
  streamUpdate: { method: 'PATCH', path: `${P}/streams/{stream}`, auth: PROJECT, summary: 'Update a stream' },
  streamDelete: { method: 'DELETE', path: `${P}/streams/{stream}`, auth: PROJECT, summary: 'Delete a stream' },
  streamListeners: { method: 'GET', path: `${P}/streams/{stream}/listeners`, auth: PROJECT, summary: 'Listeners of a stream' },
  streamMetrics: { method: 'GET', path: `${P}/streams/{stream}/metrics`, auth: PROJECT, summary: 'One stream’s listener series for the last 30 minutes (its own listeners only, on any cloud or Wavey Cloud)' },

  // clouds
  cloudList: { method: 'GET', path: `${P}/clouds`, auth: PROJECT, summary: 'List clouds' },
  cloudCreate: { method: 'POST', path: `${P}/clouds`, auth: PROJECT, manage: true, summary: 'Create a cloud (draft)' },
  cloudGet: { method: 'GET', path: C, auth: PROJECT, summary: 'Get a cloud' },
  cloudUpdate: { method: 'PATCH', path: C, auth: PROJECT, manage: true, summary: 'Change a cloud’s caps' },
  cloudDelete: { method: 'DELETE', path: C, auth: PROJECT, manage: true, summary: 'Delete a cloud that is not deployed' },
  cloudDeploy: { method: 'POST', path: `${C}/deploy`, auth: PROJECT, manage: true, summary: 'Deploy the cloud' },
  cloudDeployCheck: { method: 'POST', path: `${C}/deploy/check`, auth: PROJECT, manage: true, summary: 'Run every check of a deploy with this body; queues nothing' },
  cloudScale: { method: 'POST', path: `${C}/scale`, auth: PROJECT, manage: true, summary: 'Set a region’s edge count' },
  cloudRegionPower: { method: 'POST', path: `${C}/regions/{region}/power`, auth: PROJECT, manage: true, staff: true, summary: 'Sleep (delete Linodes to save cost) or wake/add a non-origin region' },
  cloudUpgrade: { method: 'POST', path: `${C}/upgrade`, auth: PROJECT, manage: true, summary: 'Rolling upgrade to a kit' },
  cloudTeardown: { method: 'POST', path: `${C}/teardown`, auth: PROJECT, manage: true, summary: 'Tear the cloud down' },
  cloudMarkDownInfo: { method: 'GET', path: `${C}/mark-down`, auth: PROJECT, summary: 'Who may mark a cloud down whose agent is gone, and what to remove in the Linode account first' },
  cloudMarkDown: { method: 'POST', path: `${C}/mark-down`, auth: USER, manage: true, summary: 'Org owners and admins: mark down a byo cloud on the org’s own agent once that agent is gone and its instances were removed by hand' },
  cloudWatchdog: { method: 'POST', path: `${C}/watchdog`, auth: PROJECT, manage: true, summary: 'Extend the lab watchdog (at most 6 h from now, and from the run’s start)' },
  capacityGet: { method: 'GET', path: `${C}/capacity`, auth: PROJECT, summary: 'Provisioned capacity per region' },
  capacityPut: { method: 'PUT', path: `${C}/capacity`, auth: PROJECT, manage: true, summary: 'Set provisioned capacity' },
  autoscaleGet: { method: 'GET', path: `${C}/autoscale`, auth: PROJECT, summary: 'Autoscaling policies' },
  autoscalePut: { method: 'PUT', path: `${C}/autoscale`, auth: PROJECT, manage: true, summary: 'Set autoscaling policies' },
  cloudLive: { method: 'GET', path: `${C}/live`, auth: PROJECT, summary: 'Latest snapshot and listener QoE' },
  cloudMetrics: { method: 'GET', path: `${C}/metrics`, auth: PROJECT, summary: 'Metric series' },
  cloudNodes: { method: 'GET', path: `${C}/nodes`, auth: PROJECT, summary: 'Nodes' },
  cloudEvents: { method: 'GET', path: `${C}/events`, auth: PROJECT, summary: 'Events' },
  cloudLogs: { method: 'GET', path: `${C}/logs`, auth: PROJECT, summary: 'Agent and job logs' },
  cloudJobs: { method: 'GET', path: `${C}/jobs`, auth: PROJECT, summary: 'Jobs' },
  cloudJobGet: { method: 'GET', path: `${C}/jobs/{job}`, auth: PROJECT, summary: 'One job with its progress' },
  cloudJobCancel: { method: 'POST', path: `${C}/jobs/{job}/cancel`, auth: PROJECT, manage: true, summary: 'Cancel a job' },
  cloudLoadtestStart: { method: 'POST', path: `${C}/loadtest`, auth: PROJECT, manage: true, summary: 'Start a load test: listener hosts in each region read its edges' },
  cloudLoadtestList: { method: 'GET', path: `${C}/loadtest`, auth: PROJECT, summary: 'Load tests of a cloud, newest first, with results' },
  cloudLoadtestGet: { method: 'GET', path: `${C}/loadtest/{job}`, auth: PROJECT, summary: 'One load test with its progress and results' },

  // jobs of every cloud of a project
  projectJobs: { method: 'GET', path: `${P}/jobs`, auth: PROJECT, summary: 'Jobs of every cloud of the project, newest first' },
  projectJobGet: { method: 'GET', path: `${P}/jobs/{job}`, auth: PROJECT, summary: 'One job of the project, with its cloud name' },
  projectEvents: { method: 'GET', path: `${P}/events`, auth: PROJECT, summary: 'Events of every cloud of the project (and of none), newest first, each with its cloud name; a token limited to one cloud gets that cloud’s alone' },

  // usage
  usageGet: { method: 'GET', path: `${P}/usage`, auth: PROJECT, summary: 'Usage and estimated cost' },
  billingGet: { method: 'GET', path: `${P}/billing`, auth: PROJECT, summary: 'Daily billing records (estimates; no charges during the preview)' },
  quotaGet: { method: 'GET', path: `${P}/quota`, auth: PROJECT, summary: 'The project’s plan, quotas and use of them' },

  // Stripe billing
  billingStatus: { method: 'GET', path: '/v1/billing/status', auth: USER, summary: 'Current org billing, subscription, suspension state, and recent invoices' },
  billingCheckout: { method: 'POST', path: '/v1/billing/checkout', auth: USER, summary: 'Create a Stripe Checkout session for an org subscription' },
  billingPortal: { method: 'POST', path: '/v1/billing/portal', auth: USER, summary: 'Create a Stripe Billing Portal session for an org' },
  billingWebhook: { method: 'POST', path: '/v1/billing/webhook', auth: ['public'], summary: 'Signed Stripe billing webhook (HMAC-SHA256 Stripe-Signature)' },

  // webhooks
  webhookList: { method: 'GET', path: `${P}/webhooks`, auth: PROJECT, summary: 'List webhook endpoints' },
  webhookCreate: { method: 'POST', path: `${P}/webhooks`, auth: PROJECT, summary: 'Add a webhook endpoint' },
  webhookDelete: { method: 'DELETE', path: `${P}/webhooks/{webhook}`, auth: PROJECT, summary: 'Remove a webhook endpoint' },
  webhookTest: { method: 'POST', path: `${P}/webhooks/{webhook}/test`, auth: PROJECT, summary: 'Send a test event' },
  webhookDeliveries: { method: 'GET', path: `${P}/webhooks/{webhook}/deliveries`, auth: PROJECT, summary: 'Delivery log' },

  // agents (dashboard side)
  agentEnrolmentCreate: { method: 'POST', path: '/v1/agents/enrolments', auth: PROJECT, summary: 'Make a one-time agent enrolment token' },
  agentList: { method: 'GET', path: '/v1/agents', auth: USER, summary: 'List agents' },
  agentGet: { method: 'GET', path: '/v1/agents/{agent}', auth: USER, summary: 'One agent, with the kits it has' },
  agentRevoke: { method: 'DELETE', path: '/v1/agents/{agent}', auth: USER, summary: 'Revoke an agent (refused while it runs a deployed cloud, unless staff force it)' },

  // Linode connections: a Linode token sealed in the browser to a Wavey-managed agent (api/linode.ts)
  linodeManagedAgentList: { method: 'GET', path: '/v1/linode/managed-agents', auth: USER, summary: 'Wavey-managed agents a Linode token can be sealed to (public keys)' },
  linodeConnectionList: { method: 'GET', path: '/v1/linode/connections', auth: USER, summary: 'List Linode connections (never the sealed token)' },
  linodeConnectionCreate: { method: 'POST', path: '/v1/linode/connections', auth: USER, summary: 'Store a sealed Linode token for a managed agent; the agent verifies it' },
  linodeConnectionGet: { method: 'GET', path: '/v1/linode/connections/{connection}', auth: USER, summary: 'One Linode connection' },
  linodeConnectionVerify: { method: 'POST', path: '/v1/linode/connections/{connection}/verify', auth: USER, summary: 'Ask the agent to check the token again (read-only calls)' },
  linodeConnectionDelete: { method: 'DELETE', path: '/v1/linode/connections/{connection}', auth: USER, summary: 'Revoke a Linode connection: the sealed token is deleted' },
  projectLinodeConnectionAgent: { method: 'GET', path: `${P}/linode/connections/{connection}/agent`, auth: PROJECT, summary: 'The managed agent of a Linode connection of the project’s org, with its watchdog limit (API keys too)' },

  // agent side
  agentEnrol: { method: 'POST', path: '/v1/agent/enrol', auth: ['enrolment_token'], summary: 'Exchange an enrolment token for an agent key' },
  agentHeartbeat: { method: 'POST', path: '/v1/agent/heartbeat', auth: ['agent'], summary: 'Heartbeat' },
  agentJobNext: { method: 'GET', path: '/v1/agent/jobs/next', auth: ['agent'], summary: 'Long-poll for the next job' },
  agentJobCreate: { method: 'POST', path: '/v1/agent/jobs', auth: ['agent'], summary: 'Record a job the agent started itself' },
  agentJobProgress: { method: 'POST', path: '/v1/agent/jobs/{job}/progress', auth: ['agent'], summary: 'Job progress' },
  agentJobFinish: { method: 'POST', path: '/v1/agent/jobs/{job}/finish', auth: ['agent'], summary: 'Finish a job' },
  agentTelemetry: { method: 'POST', path: '/v1/agent/telemetry', auth: ['agent'], summary: 'Cloud snapshots' },
  agentEvents: { method: 'POST', path: '/v1/agent/events', auth: ['agent'], summary: 'Events' },
  agentLogs: { method: 'POST', path: '/v1/agent/logs', auth: ['agent'], summary: 'Log lines' },
  agentDnsUpsert: { method: 'POST', path: '/v1/agent/clouds/{cloud}/dns', auth: ['agent'], summary: "Create or update the cloud run's DNS records (A per edge, ACME TXT) under <run id>.ntc.wavey.io" },
  agentDnsDelete: { method: 'DELETE', path: '/v1/agent/clouds/{cloud}/dns', auth: ['agent'], summary: "Delete the cloud run's DNS records (all, or by type, names and value)" },
  agentEdgeAuthSnapshot: { method: 'GET', path: '/v1/agent/clouds/{cloud}/auth-snapshot', auth: ['agent'], summary: '1-second edge auth control snapshot (signing keys, epochs, revocations, tenant caps)' },
  agentEdgeUsage: { method: 'POST', path: '/v1/agent/clouds/{cloud}/edge-usage', auth: ['agent'], summary: 'Authoritative per-tenant edge egress and session usage deltas' },
  agentEdgeAuthRevoke: { method: 'POST', path: '/v1/agent/clouds/{cloud}/auth-revoke', auth: ['agent', 'session', 'personal_token'], summary: 'Bump tenant/stream grant epoch, revoke a session, or rotate edge signing key' },
  agentLinodeVerify: { method: 'POST', path: '/v1/agent/linode/connections/{connection}/verify', auth: ['agent'], summary: 'Result of the read-only check of a sealed Linode token' },

  // media sessions
  listen: { method: 'POST', path: '/v1/listen', auth: ['listener_token'], summary: 'Start a listener session' },
  listenStats: { method: 'POST', path: '/v1/listen/stats', auth: ['listen_session'], summary: 'Listener stats beacon' },
  publish: { method: 'POST', path: '/v1/publish', auth: ['publisher_token'], summary: 'Get ingest targets for a publisher' },
} as const satisfies Record<string, EndpointDef>;

export type EndpointName = keyof typeof ENDPOINTS;

type None = undefined;

/** Query, body and response type of each endpoint. */
export interface EndpointTypes {
  signup: { query: None; body: SignupRequest; response: SignupResponse };
  login: { query: None; body: LoginRequest; response: LoginResponse };
  zerothExchange: { query: None; body: ZerothExchangeRequest; response: LoginResponse };
  magicRequest: { query: None; body: MagicLinkRequestBody; response: MagicLinkRequestResponse };
  magicPoll: { query: None; body: MagicLinkPollBody; response: MagicLinkPollResponse };
  magicConsume: { query: None; body: MagicLinkConsumeBody; response: MagicLinkConsumeResponse };
  logout: { query: None; body: None; response: Ok };
  me: { query: None; body: None; response: MeResponse };
  whoami: { query: None; body: None; response: WhoamiResponse };
  cliTokenCreate: { query: None; body: CliTokenCreateRequest; response: CliTokenCreateResponse };

  waitlistJoin: { query: None; body: WaitlistRequest; response: WaitlistResponse };
  adminInviteCreate: { query: None; body: InviteCreateRequest; response: InviteCreateResponse };
  adminWaitlistList: { query: ListQuery; body: None; response: List<WaitlistEntry> };
  adminUserCreate: { query: None; body: AdminUserCreateRequest; response: AdminUserCreateResponse };
  adminBootstrap: { query: None; body: AdminBootstrapRequest; response: AdminBootstrapResponse };

  adminHostedRegionList: { query: None; body: None; response: List<HostedRegion> };
  adminHostedRegionPut: { query: None; body: HostedRegionPutRequest; response: HostedRegion };
  adminHostedRegionDelete: { query: None; body: None; response: Deleted };
  adminHostedCloudList: { query: None; body: None; response: List<HostedCloudCandidate> };
  adminPlanList: { query: None; body: None; response: List<Plan> };
  adminPlanPut: { query: None; body: PlanPutRequest; response: Plan };
  adminProjectList: { query: ListQuery & { q?: string }; body: None; response: List<AdminProject> };
  adminProjectQuotaPut: { query: None; body: ProjectQuotaPutRequest; response: AdminProject };
  adminCloudMarkDown: { query: None; body: CloudMarkDownRequest; response: CloudMarkDownResponse };
  hostedRegions: { query: None; body: None; response: HostedRegionsResponse };
  hostedMetrics: { query: HostedMetricsQuery; body: None; response: HostedMetricsResponse };

  projectList: { query: ListQuery; body: None; response: List<Project> };
  projectCreate: { query: None; body: ProjectCreateRequest; response: Project };
  projectGet: { query: None; body: None; response: Project };
  projectUpdate: { query: None; body: ProjectUpdateRequest; response: Project };
  projectDelete: { query: None; body: None; response: Deleted };

  keyList: { query: ListQuery; body: None; response: List<ApiKey> };
  keyCreate: { query: None; body: ApiKeyCreateRequest; response: ApiKeyCreateResponse };
  keyDelete: { query: None; body: None; response: Deleted };
  tokenCreate: { query: None; body: TokenCreateRequest; response: TokenCreateResponse };

  streamList: { query: ListQuery & { status?: Stream['status']; cloud_id?: string }; body: None; response: List<Stream> };
  streamCreate: { query: None; body: StreamCreateRequest; response: Stream };
  streamGet: { query: None; body: None; response: Stream };
  streamUpdate: { query: None; body: StreamUpdateRequest; response: Stream };
  streamDelete: { query: None; body: None; response: Deleted };
  streamListeners: { query: StreamListenersQuery; body: None; response: StreamListenersResponse };
  streamMetrics: { query: StreamMetricsQuery; body: None; response: StreamMetricsResponse };

  cloudList: { query: ListQuery; body: None; response: List<Cloud> };
  cloudCreate: { query: None; body: CloudCreateRequest; response: Cloud };
  cloudGet: { query: None; body: None; response: Cloud };
  cloudUpdate: { query: None; body: CloudUpdateRequest; response: CloudUpdateResponse };
  cloudDelete: { query: None; body: None; response: Deleted };
  cloudDeploy: { query: None; body: CloudDeployRequest; response: CloudJobResponse };
  cloudDeployCheck: { query: None; body: CloudDeployRequest; response: CloudDeployCheckResponse };
  cloudScale: { query: None; body: CloudScaleRequest; response: CloudJobResponse };
  cloudRegionPower: { query: None; body: CloudRegionPowerRequest; response: CloudJobResponse };
  cloudUpgrade: { query: None; body: CloudUpgradeRequest; response: CloudJobResponse };
  cloudTeardown: { query: None; body: CloudTeardownRequest; response: CloudJobResponse };
  cloudMarkDownInfo: { query: None; body: None; response: CloudMarkDownInfo };
  cloudMarkDown: { query: None; body: CloudOwnerMarkDownRequest; response: CloudMarkDownResponse };
  cloudWatchdog: { query: None; body: CloudWatchdogRequest; response: Cloud };
  capacityGet: { query: None; body: None; response: CapacityResponse };
  capacityPut: { query: None; body: CapacityUpdateRequest; response: CapacityUpdateResponse };
  autoscaleGet: { query: None; body: None; response: AutoscaleResponse };
  autoscalePut: { query: None; body: AutoscaleUpdateRequest; response: AutoscaleUpdateResponse };
  cloudLive: { query: None; body: None; response: LiveResponse };
  cloudMetrics: { query: MetricsQuery; body: None; response: MetricsResponse };
  cloudNodes: { query: ListQuery; body: None; response: List<CloudNode> };
  cloudEvents: { query: EventsQuery; body: None; response: List<CloudEvent> };
  cloudLogs: { query: LogsQuery; body: None; response: LogsResponse };
  cloudJobs: { query: JobsQuery; body: None; response: List<CloudJob> };
  cloudJobGet: { query: None; body: None; response: CloudJob };
  cloudJobCancel: { query: None; body: None; response: Job };
  cloudLoadtestStart: { query: None; body: CloudLoadtestRequest; response: CloudJobResponse };
  cloudLoadtestList: { query: ListQuery; body: None; response: List<Job> };
  cloudLoadtestGet: { query: None; body: None; response: Job };

  projectJobs: { query: ProjectJobsQuery; body: None; response: List<ProjectJob> };
  projectJobGet: { query: None; body: None; response: ProjectJob };
  projectEvents: { query: ProjectEventsQuery; body: None; response: List<ProjectEvent> };

  usageGet: { query: UsageQuery; body: None; response: UsageResponse };
  billingGet: { query: BillingQuery; body: None; response: BillingResponse };
  quotaGet: { query: None; body: None; response: QuotaResponse };

  billingStatus: { query: BillingStatusQuery; body: None; response: BillingStatusResponse };
  billingCheckout: { query: None; body: BillingCheckoutRequest; response: BillingCheckoutResponse };
  billingPortal: { query: None; body: BillingPortalRequest; response: BillingPortalResponse };
  billingWebhook: { query: None; body: unknown; response: BillingWebhookResponse };

  webhookList: { query: ListQuery; body: None; response: List<WebhookEndpoint> };
  webhookCreate: { query: None; body: WebhookCreateRequest; response: WebhookEndpoint };
  webhookDelete: { query: None; body: None; response: Deleted };
  webhookTest: { query: None; body: None; response: WebhookTestResponse };
  webhookDeliveries: { query: ListQuery; body: None; response: List<WebhookDelivery> };

  agentEnrolmentCreate: { query: None; body: AgentEnrolmentCreateRequest; response: AgentEnrolmentCreateResponse };
  agentList: { query: ListQuery; body: None; response: List<Agent> };
  agentGet: { query: None; body: None; response: Agent };
  agentRevoke: { query: AgentRevokeQuery; body: None; response: AgentRevokeResponse };

  linodeManagedAgentList: { query: None; body: None; response: List<ManagedAgent> };
  linodeConnectionList: { query: ListQuery & { org_id?: string }; body: None; response: List<LinodeConnection> };
  linodeConnectionCreate: { query: None; body: LinodeConnectionCreateRequest; response: LinodeConnection };
  linodeConnectionGet: { query: None; body: None; response: LinodeConnection };
  linodeConnectionVerify: { query: None; body: None; response: LinodeConnection };
  linodeConnectionDelete: { query: LinodeConnectionDeleteQuery; body: None; response: LinodeConnectionDeleteResponse };
  projectLinodeConnectionAgent: { query: None; body: None; response: LinodeConnectionAgent };

  agentEnrol: { query: None; body: AgentEnrolRequest; response: AgentEnrolResponse };
  agentHeartbeat: { query: None; body: AgentHeartbeatRequest; response: AgentHeartbeatResponse };
  agentJobNext: { query: AgentJobNextQuery; body: None; response: AgentJobNextResponse };
  agentJobCreate: { query: None; body: AgentJobCreateRequest; response: AgentJobCreateResponse };
  agentJobProgress: { query: None; body: AgentJobProgressRequest; response: AgentJobProgressResponse };
  agentJobFinish: { query: None; body: AgentJobFinishRequest; response: AgentJobFinishResponse };
  agentTelemetry: { query: None; body: AgentTelemetryRequest; response: AgentTelemetryResponse };
  agentEvents: { query: None; body: AgentEventsRequest; response: AgentEventsResponse };
  agentLogs: { query: None; body: AgentLogsRequest; response: AgentLogsResponse };
  agentDnsUpsert: { query: None; body: AgentDnsUpsertRequest; response: AgentDnsResponse };
  agentDnsDelete: { query: None; body: AgentDnsDeleteRequest; response: AgentDnsDeleteResponse };
  agentEdgeAuthSnapshot: { query: { since?: number }; body: None; response: AuthControlSnapshotWire };
  agentEdgeUsage: { query: None; body: EdgeUsageReportRequest; response: EdgeUsageReportResponse };
  agentEdgeAuthRevoke: { query: None; body: EdgeAuthRevokeRequest; response: EdgeAuthRevokeResponse };
  agentLinodeVerify: { query: None; body: AgentLinodeVerifyRequest; response: Ok };

  listen: { query: None; body: ListenRequest; response: ListenResponse };
  listenStats: { query: None; body: ListenStatsRequest; response: ListenStatsResponse };
  publish: { query: None; body: PublishRequest; response: PublishResponse };
}

// Compile-time check: the table and the type map name the same endpoints.
type Missing = Exclude<EndpointName, keyof EndpointTypes> | Exclude<keyof EndpointTypes, EndpointName>;
const _sameEndpoints: [Missing] extends [never] ? true : Missing = true;
void _sameEndpoints;

export type EndpointQuery<K extends EndpointName> = EndpointTypes[K]['query'];
export type EndpointBody<K extends EndpointName> = EndpointTypes[K]['body'];
export type EndpointResponse<K extends EndpointName> = EndpointTypes[K]['response'];

// ---- path templates ----

type ParamNames<T extends string> = T extends `${string}{${infer N}}${infer Rest}` ? N | ParamNames<Rest> : never;

/** `{project: string, cloud: string}` for `/v1/projects/{project}/clouds/{cloud}`. */
export type PathParams<T extends string> = { [K in ParamNames<T>]: string };

export type EndpointParams<K extends EndpointName> = PathParams<(typeof ENDPOINTS)[K]['path']>;

/** Fills a path template; each value is URI-encoded. Throws on a missing value. */
export function buildPath<T extends string>(template: T, params: PathParams<T>): string {
  return template.replace(/\{([a-z_]+)\}/g, (_, name: string) => {
    const v = (params as Record<string, string | undefined>)[name];
    if (v === undefined || v === '') throw new Error(`missing path parameter ${name} for ${template}`);
    return encodeURIComponent(v);
  });
}

export function endpointPath<K extends EndpointName>(name: K, params: EndpointParams<K>): string {
  return buildPath(ENDPOINTS[name].path, params as PathParams<(typeof ENDPOINTS)[K]['path']>);
}

/** Matches a concrete pathname against a template; returns decoded params or null. */
export function matchPath(template: string, pathname: string): Record<string, string> | null {
  const t = template.split('/');
  const p = pathname.replace(/\/+$/, '').split('/');
  if (t.length !== p.length) return null;
  const out: Record<string, string> = {};
  for (let i = 0; i < t.length; i++) {
    const seg = t[i] as string;
    const val = p[i] as string;
    const m = /^\{([a-z_]+)\}$/.exec(seg);
    if (m) {
      if (val === '') return null;
      try {
        out[m[1] as string] = decodeURIComponent(val);
      } catch {
        return null;
      }
    } else if (seg !== val) return null;
  }
  return out;
}

/** Finds the endpoint for a method and pathname. Literal segments win over params. */
export function findEndpoint(method: string, pathname: string): { name: EndpointName; params: Record<string, string> } | null {
  let best: { name: EndpointName; params: Record<string, string>; literals: number } | null = null;
  for (const name of Object.keys(ENDPOINTS) as EndpointName[]) {
    const def: EndpointDef = ENDPOINTS[name];
    if (def.method !== method.toUpperCase()) continue;
    const params = matchPath(def.path, pathname);
    if (!params) continue;
    const literals = def.path.split('/').filter((s) => !s.startsWith('{')).length;
    if (!best || literals > best.literals) best = { name, params, literals };
  }
  return best ? { name: best.name, params: best.params } : null;
}

export type QueryValue = string | number | boolean | readonly (string | number)[] | null | undefined;

/** Serialises a query object: arrays comma-joined, undefined/null skipped. Returns "" or "?a=1&b=2". */
export function buildQuery(query: object | undefined): string {
  if (!query) return '';
  const parts: string[] = [];
  for (const [k, v] of Object.entries(query as Record<string, QueryValue>)) {
    if (v === undefined || v === null) continue;
    const s = Array.isArray(v) ? v.join(',') : String(v);
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(s)}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}
