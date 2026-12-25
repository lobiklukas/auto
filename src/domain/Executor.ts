/**
 * The executor protocol: a worker pulls runs from the server over HTTP
 * (`Authorization: Bearer $AUTO_EXECUTOR_TOKEN`), keeps their leases alive,
 * streams their logs and spans and reports how they finished.
 */
import { Effect, Schema } from "effect";
import { Automation } from "./Automation.ts";
import { Timestamp } from "./Ids.ts";
import { FinishStatus, LogStream, Run } from "./Run.ts";
import { SecretValue } from "./Secret.ts";
import { Span } from "./Span.ts";

export const WorkerId = Schema.String.pipe(Schema.check(Schema.isBetweenLength(1, 200)));

/** A claimed run's attempt (1 on the first claim). */
export const Attempt = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(1)));

/**
 * The lease a run-scoped call acts under: the worker and the attempt it
 * claimed. A worker that re-claims a run gets a new attempt, so the old
 * attempt's calls are refused.
 */
export const Lease = Schema.Struct({ workerId: WorkerId, attempt: Attempt });
export type Lease = typeof Lease.Type;

/** The most runs one claim asks for (a worker's slots). */
export const MAX_CLAIM_SLOTS = 64;

export const ClaimRequest = Schema.Struct({
  workerId: WorkerId,
  slots: Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: MAX_CLAIM_SLOTS }))),
});
export type ClaimRequest = typeof ClaimRequest.Type;

/** A secret binding resolved and decrypted at claim time; never stored by the worker. */
export const ResolvedSecret = Schema.Struct({
  env: Schema.String,
  value: SecretValue,
});
export type ResolvedSecret = typeof ResolvedSecret.Type;

export const ClaimedRun = Schema.Struct({
  run: Run,
  automation: Automation,
  secrets: Schema.Array(ResolvedSecret),
  /** True when attempt > 1: the worker reuses the run's state dir. */
  resume: Schema.Boolean,
  /** Heartbeat at least every leaseMs / 3. */
  leaseMs: Schema.Int,
});
export type ClaimedRun = typeof ClaimedRun.Type;

export const ClaimResponse = Schema.Struct({ runs: Schema.Array(ClaimedRun) });
export type ClaimResponse = typeof ClaimResponse.Type;

export const HeartbeatRequest = Lease;
export type HeartbeatRequest = typeof HeartbeatRequest.Type;

export const HeartbeatResponse = Schema.Struct({
  cancelRequested: Schema.Boolean,
  leaseExpiresAt: Timestamp,
});
export type HeartbeatResponse = typeof HeartbeatResponse.Type;

/** The most text one log chunk carries; a worker splits longer output. */
export const MAX_LOG_CHUNK_CHARS = 16_384;

export const LogChunkInput = Schema.Struct({
  stream: LogStream,
  text: Schema.String.pipe(Schema.check(Schema.isMaxLength(MAX_LOG_CHUNK_CHARS))),
});
export type LogChunkInput = typeof LogChunkInput.Type;

export const MAX_LOG_CHUNKS_PER_REQUEST = 1000;

export const LogsRequest = Schema.Struct({
  ...Lease.fields,
  chunks: Schema.Array(LogChunkInput).pipe(
    Schema.check(Schema.isMaxLength(MAX_LOG_CHUNKS_PER_REQUEST)),
  ),
});
export type LogsRequest = typeof LogsRequest.Type;

export const LogsResponse = Schema.Struct({ lastSeq: Schema.Int });
export type LogsResponse = typeof LogsResponse.Type;

export const MAX_SPANS_PER_REQUEST = 100;

export const SpansRequest = Schema.Struct({
  ...Lease.fields,
  spans: Schema.Array(Span).pipe(Schema.check(Schema.isMaxLength(MAX_SPANS_PER_REQUEST))),
});
export type SpansRequest = typeof SpansRequest.Type;

export const SpansResponse = Schema.Struct({ lastSeq: Schema.Int });
export type SpansResponse = typeof SpansResponse.Type;

export const FinishRequest = Schema.Struct({
  ...Lease.fields,
  status: FinishStatus,
  exitCode: Schema.NullOr(Schema.Int),
  error: Schema.NullOr(Schema.String),
  /** The workflow's `result.json`, or null; an older worker that omits it decodes to null. */
  result: Schema.NullOr(Schema.Unknown).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed<null>(null)),
  ),
});
export type FinishRequest = typeof FinishRequest.Type;
