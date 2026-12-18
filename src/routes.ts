/**
 * One source of truth for the API's paths. The portable routes, the Cloudflare
 * edge and stack, the UI client, and the browser tests all read them from here.
 */
export const API_PREFIX = "/api";
export const HOOKS_PREFIX = "/hooks";

export const PATTERNS = {
  health: `${API_PREFIX}/health`,
  automations: `${API_PREFIX}/automations`,
  automation: `${API_PREFIX}/automations/:id`,
  runs: `${API_PREFIX}/runs`,
  run: `${API_PREFIX}/runs/:id`,
  hook: `${HOOKS_PREFIX}/:id`,
} as const;

/** Paths the edge worker sends to the API Worker instead of the client assets. */
export const WORKER_FIRST_PATTERNS = [`${API_PREFIX}/*`, `${HOOKS_PREFIX}/*`] as const;

export const isApiRequestPath = (pathname: string): boolean =>
  pathname.startsWith(`${API_PREFIX}/`) || pathname.startsWith(`${HOOKS_PREFIX}/`);

/** Path builders for clients (UI, tests, scripts). */
export const apiPaths = {
  health: () => PATTERNS.health,
  automations: () => PATTERNS.automations,
  automation: (id: string) => `${PATTERNS.automations}/${encodeURIComponent(id)}`,
  runs: (automationId?: string) =>
    automationId === undefined
      ? PATTERNS.runs
      : `${PATTERNS.runs}?automationId=${encodeURIComponent(automationId)}`,
  run: (id: string) => `${API_PREFIX}/runs/${encodeURIComponent(id)}`,
  hook: (id: string) => `${HOOKS_PREFIX}/${encodeURIComponent(id)}`,
} as const;
