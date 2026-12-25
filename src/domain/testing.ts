/** Decoded domain values for the tests of the API's clients (the UI, `AutoClient`). */
import { Schema } from "effect";
import { Automation } from "./Automation.ts";
import { Delivery } from "./Delivery.ts";
import { Run, RunLogChunk, type RunStatus } from "./Run.ts";
import { Secret } from "./Secret.ts";
import { RunSpan } from "./Span.ts";

export const automationJson = {
  id: "aut_00000000000000000000000000",
  name: "Nightly build",
  repo: "/repos/nightly",
  ref: null,
  autoDir: ".auto",
  env: [{ key: "NODE_ENV", value: "production" }],
  secrets: [],
  trigger: { kind: "http" },
  notify: null,
  concurrency: 1,
  maxAttempts: 3,
  dedupe: "active",
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

export const testAutomation = (fields: Partial<typeof Automation.Encoded> = {}): Automation =>
  Schema.decodeUnknownSync(Automation)({ ...automationJson, ...fields });

const FINISHED_AT: Partial<Record<RunStatus, string>> = {
  succeeded: "2026-01-01T00:00:01.250Z",
  failed: "2026-01-01T00:00:01.250Z",
  cancelled: "2026-01-01T00:00:01.250Z",
  interrupted: "2026-01-01T00:00:01.250Z",
};

export const testRun = (
  fields: {
    readonly id?: string;
    readonly status?: RunStatus;
    readonly exitCode?: number | null;
    readonly error?: string | null;
    readonly result?: unknown;
    readonly cancelRequested?: boolean;
  } = {},
): Run => {
  const status = fields.status ?? "succeeded";
  return Schema.decodeUnknownSync(Run)({
    id: fields.id ?? "run_00000000000000000000000000",
    automationId: automationJson.id,
    deliveryId: null,
    status,
    event: { name: "auto" },
    dedupeKey: null,
    attempt: status === "queued" ? 0 : 1,
    maxAttempts: 3,
    cancelRequested: fields.cancelRequested ?? false,
    workerId: status === "running" ? "worker-1" : null,
    leaseExpiresAt: null,
    exitCode: fields.exitCode ?? (status === "succeeded" ? 0 : null),
    error: fields.error ?? null,
    result: fields.result ?? null,
    queuedAt: "2025-12-31T23:59:59.000Z",
    startedAt: status === "queued" ? null : "2026-01-01T00:00:00.000Z",
    finishedAt: FINISHED_AT[status] ?? null,
  });
};

export const testLogChunk = (
  seq: number,
  text: string,
  stream: RunLogChunk["stream"] = "stdout",
): RunLogChunk =>
  Schema.decodeUnknownSync(RunLogChunk)({
    runId: "run_00000000000000000000000000",
    seq,
    stream,
    text,
    at: "2026-01-01T00:00:00.500Z",
  });

/** A span named `name` with the id `spanId`, from `startMs` after 2026-01-01T00:00:00Z. */
export const testSpan = (
  seq: number,
  spanId: string,
  fields: Partial<Omit<typeof RunSpan.Encoded, "seq" | "spanId">> = {},
): RunSpan =>
  Schema.decodeUnknownSync(RunSpan)({
    runId: "run_00000000000000000000000000",
    seq,
    attempt: 1,
    traceId: "trace-1",
    spanId,
    parentSpanId: null,
    name: spanId,
    kind: "internal",
    durationMs: 100,
    status: "unset",
    statusMessage: null,
    attributes: {},
    events: [],
    ...fields,
    startMs: Date.UTC(2026, 0, 1) + (fields.startMs ?? 0),
  });

export const testDelivery = (run: Run | null): Delivery =>
  Schema.decodeUnknownSync(Delivery)({
    id: "dlv_00000000000000000000000000",
    automationId: automationJson.id,
    source: "http",
    status: run === null ? "ignored" : "accepted",
    reason: run === null ? "automation is disabled" : null,
    receivedAt: "2026-01-01T00:00:00.000Z",
    evaluatedAt: "2026-01-01T00:00:00.000Z",
    headers: {},
    body: { name: "auto" },
    event: run === null ? null : { name: "auto" },
    dedupeKey: null,
    runId: run?.id ?? null,
  });

export const testSecret = (
  fields: {
    readonly id?: string;
    readonly name?: string;
    readonly description?: string;
    readonly lastUsedAt?: string | null;
    readonly usedBy?: ReadonlyArray<string>;
  } = {},
): Secret =>
  Schema.decodeUnknownSync(Secret)({
    id: fields.id ?? "sec_00000000000000000000000000",
    name: fields.name ?? "GH_TOKEN",
    description: fields.description ?? "",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    lastUsedAt: fields.lastUsedAt ?? null,
    usedBy: fields.usedBy ?? [],
  });
