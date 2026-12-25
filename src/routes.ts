/**
 * One source of truth for the API's paths. The portable routes, the Cloudflare
 * edge and stack, the UI client, the executor and the tests read them from here.
 */
export const API_PREFIX = "/api";
export const HOOKS_PREFIX = "/hooks";
/** Better Auth's own routes; the OAuth callbacks are `/api/auth/callback/<provider>`. */
export const AUTH_PREFIX = `${API_PREFIX}/auth`;

export const PATTERNS = {
  health: `${API_PREFIX}/health`,
  session: `${API_PREFIX}/session`,
  signIn: `${API_PREFIX}/sign-in`,
  auth: `${AUTH_PREFIX}/*`,
  members: `${API_PREFIX}/members`,
  member: `${API_PREFIX}/members/:id`,
  invitations: `${API_PREFIX}/invitations`,
  invitation: `${API_PREFIX}/invitations/:id`,
  automations: `${API_PREFIX}/automations`,
  automation: `${API_PREFIX}/automations/:id`,
  automationRuns: `${API_PREFIX}/automations/:id/runs`,
  secrets: `${API_PREFIX}/secrets`,
  secret: `${API_PREFIX}/secrets/:id`,
  runs: `${API_PREFIX}/runs`,
  run: `${API_PREFIX}/runs/:id`,
  runLogs: `${API_PREFIX}/runs/:id/logs`,
  runSpans: `${API_PREFIX}/runs/:id/spans`,
  runCancel: `${API_PREFIX}/runs/:id/cancel`,
  runRetry: `${API_PREFIX}/runs/:id/retry`,
  deliveries: `${API_PREFIX}/deliveries`,
  delivery: `${API_PREFIX}/deliveries/:id`,
  deliveryReplay: `${API_PREFIX}/deliveries/:id/replay`,
  notifications: `${API_PREFIX}/notifications`,
  scheduleTick: `${API_PREFIX}/schedule/tick`,
  executorClaim: `${API_PREFIX}/executor/claim`,
  executorHeartbeat: `${API_PREFIX}/executor/runs/:id/heartbeat`,
  executorLogs: `${API_PREFIX}/executor/runs/:id/logs`,
  executorSpans: `${API_PREFIX}/executor/runs/:id/spans`,
  executorFinish: `${API_PREFIX}/executor/runs/:id/finish`,
  hook: `${HOOKS_PREFIX}/:id`,
} as const;

/** Paths the edge worker sends to the API Worker instead of the client assets. */
export const WORKER_FIRST_PATTERNS = [`${API_PREFIX}/*`, `${HOOKS_PREFIX}/*`] as const;

export const isApiRequestPath = (pathname: string): boolean =>
  pathname.startsWith(`${API_PREFIX}/`) || pathname.startsWith(`${HOOKS_PREFIX}/`);

const segment = (value: string) => encodeURIComponent(value);

const withQuery = (path: string, query: Record<string, string | number | undefined>): string => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const search = params.toString();
  return search === "" ? path : `${path}?${search}`;
};

/** The filters of the runs and deliveries lists; one left undefined is not sent. */
export type ListQueryParams = {
  readonly automationId?: string | undefined;
  readonly status?: string | undefined;
  readonly limit?: number | undefined;
};

/** The filters of the notifications list; one left undefined is not sent. */
export type NotificationQueryParams = {
  readonly automationId?: string | undefined;
  readonly runId?: string | undefined;
  readonly limit?: number | undefined;
};

/** Path builders for clients (UI, executor, tests, scripts). */
export const apiPaths = {
  health: () => PATTERNS.health,
  session: () => PATTERNS.session,
  signIn: () => PATTERNS.signIn,
  authSocial: () => `${AUTH_PREFIX}/sign-in/social`,
  authMagicLink: () => `${AUTH_PREFIX}/sign-in/magic-link`,
  members: () => PATTERNS.members,
  member: (id: string) => `${PATTERNS.members}/${segment(id)}`,
  invitations: () => PATTERNS.invitations,
  invitation: (id: string) => `${PATTERNS.invitations}/${segment(id)}`,
  automations: () => PATTERNS.automations,
  automation: (id: string) => `${PATTERNS.automations}/${segment(id)}`,
  automationRuns: (id: string) => `${PATTERNS.automations}/${segment(id)}/runs`,
  secrets: () => PATTERNS.secrets,
  secret: (id: string) => `${PATTERNS.secrets}/${segment(id)}`,
  runs: (query: ListQueryParams = {}) => withQuery(PATTERNS.runs, query),
  run: (id: string) => `${PATTERNS.runs}/${segment(id)}`,
  runLogs: (id: string, query: { after?: number; limit?: number } = {}) =>
    withQuery(`${PATTERNS.runs}/${segment(id)}/logs`, query),
  runSpans: (id: string, query: { after?: number; limit?: number } = {}) =>
    withQuery(`${PATTERNS.runs}/${segment(id)}/spans`, query),
  runCancel: (id: string) => `${PATTERNS.runs}/${segment(id)}/cancel`,
  runRetry: (id: string) => `${PATTERNS.runs}/${segment(id)}/retry`,
  deliveries: (query: ListQueryParams = {}) => withQuery(PATTERNS.deliveries, query),
  delivery: (id: string) => `${PATTERNS.deliveries}/${segment(id)}`,
  deliveryReplay: (id: string) => `${PATTERNS.deliveries}/${segment(id)}/replay`,
  notifications: (query: NotificationQueryParams = {}) => withQuery(PATTERNS.notifications, query),
  scheduleTick: () => PATTERNS.scheduleTick,
  executorClaim: () => PATTERNS.executorClaim,
  executorHeartbeat: (id: string) => `${API_PREFIX}/executor/runs/${segment(id)}/heartbeat`,
  executorLogs: (id: string) => `${API_PREFIX}/executor/runs/${segment(id)}/logs`,
  executorSpans: (id: string) => `${API_PREFIX}/executor/runs/${segment(id)}/spans`,
  executorFinish: (id: string) => `${API_PREFIX}/executor/runs/${segment(id)}/finish`,
  hook: (id: string) => `${HOOKS_PREFIX}/${segment(id)}`,
} as const;
