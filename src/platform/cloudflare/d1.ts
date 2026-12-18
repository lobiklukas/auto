/** D1 implementations of the AutomationStore and RunStore contracts. */
import type { QueryDatabaseClient } from "@alchemy.run/cloudflare/D1";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type { AutomationStoreShape, RunStoreShape } from "../../core/stores.ts";
import { AutomationStore, RunStore } from "../../core/stores.ts";
import { AutomationStorageError, EnvVar } from "../../domain/Automation.ts";
import { AutomationId, RunId, Timestamp } from "../../domain/Ids.ts";
import { RunStorageError, RunStatus } from "../../domain/Run.ts";

const AUTOMATION_COLUMNS = "id, name, repo, auto_dir AS autoDir, env, created_at AS createdAt";
const RUN_COLUMNS =
  "id, automation_id AS automationId, status, event, stdout, stderr, exit_code AS exitCode, error, started_at AS startedAt, finished_at AS finishedAt";

/** A stored automation row; `env` is a JSON-encoded array of EnvVar. */
const AutomationRow = Schema.Struct({
  id: AutomationId,
  name: Schema.String,
  repo: Schema.String,
  autoDir: Schema.String,
  env: Schema.fromJsonString(Schema.Array(EnvVar)),
  createdAt: Timestamp,
});

/** A stored run row; `event` is untrusted JSON, validated as `Schema.Unknown`. */
const RunRow = Schema.Struct({
  id: RunId,
  automationId: AutomationId,
  status: RunStatus,
  event: Schema.fromJsonString(Schema.Unknown),
  stdout: Schema.String,
  stderr: Schema.String,
  exitCode: Schema.NullOr(Schema.Int),
  error: Schema.NullOr(Schema.String),
  startedAt: Timestamp,
  finishedAt: Schema.NullOr(Timestamp),
});

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const withRaw = <A>(run: () => Promise<A>): Effect.Effect<A, string> =>
  Effect.tryPromise({
    try: run,
    catch: (error) => messageOf(error),
  });

const decodeRows = <S extends Schema.ConstraintDecoder<unknown>, E>(
  schema: S,
  rows: ReadonlyArray<unknown>,
  onError: (message: string) => E,
): Effect.Effect<ReadonlyArray<S["Type"]>, E> =>
  Effect.forEach(rows, (row) =>
    Schema.decodeUnknownEffect(schema)(row).pipe(
      Effect.mapError((issue) => onError(issue.message)),
    ),
  );

const decodeRow = <S extends Schema.ConstraintDecoder<unknown>, E>(
  schema: S,
  row: unknown,
  onError: (message: string) => E,
): Effect.Effect<S["Type"], E> =>
  Schema.decodeUnknownEffect(schema)(row).pipe(Effect.mapError((issue) => onError(issue.message)));

export const makeD1AutomationStore = (raw: D1Database): AutomationStoreShape => ({
  insert: (automation) =>
    withRaw(() =>
      raw
        .prepare(
          "INSERT INTO automations (id, name, repo, auto_dir, env, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(
          automation.id,
          automation.name,
          automation.repo,
          automation.autoDir,
          JSON.stringify(automation.env),
          automation.createdAt,
        )
        .run(),
    ).pipe(
      Effect.asVoid,
      Effect.mapError((message) => new AutomationStorageError({ message })),
    ),
  list: () =>
    withRaw(() =>
      raw
        .prepare(`SELECT ${AUTOMATION_COLUMNS} FROM automations ORDER BY created_at DESC`)
        .all<unknown>(),
    ).pipe(
      Effect.mapError((message) => new AutomationStorageError({ message })),
      Effect.flatMap((result) =>
        decodeRows(
          AutomationRow,
          result.results,
          (message) => new AutomationStorageError({ message }),
        ),
      ),
    ),
  get: (id) =>
    withRaw(() =>
      raw
        .prepare(`SELECT ${AUTOMATION_COLUMNS} FROM automations WHERE id = ?`)
        .bind(id)
        .first<unknown>(),
    ).pipe(
      Effect.mapError((message) => new AutomationStorageError({ message })),
      Effect.flatMap((row) =>
        row === null
          ? Effect.succeed(undefined)
          : decodeRow(AutomationRow, row, (message) => new AutomationStorageError({ message })),
      ),
    ),
  remove: (id) =>
    withRaw(() => raw.prepare("DELETE FROM automations WHERE id = ?").bind(id).run()).pipe(
      Effect.asVoid,
      Effect.mapError((message) => new AutomationStorageError({ message })),
    ),
});

export const makeD1RunStore = (raw: D1Database): RunStoreShape => ({
  insert: (run) =>
    withRaw(() =>
      raw
        .prepare(
          "INSERT INTO runs (id, automation_id, status, event, stdout, stderr, exit_code, error, started_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(
          run.id,
          run.automationId,
          run.status,
          JSON.stringify(run.event),
          run.stdout,
          run.stderr,
          run.exitCode,
          run.error,
          run.startedAt,
          run.finishedAt,
        )
        .run(),
    ).pipe(
      Effect.asVoid,
      Effect.mapError((message) => new RunStorageError({ message })),
    ),
  update: (run) =>
    withRaw(() =>
      raw
        .prepare(
          "UPDATE runs SET status = ?, stdout = ?, stderr = ?, exit_code = ?, error = ?, finished_at = ? WHERE id = ?",
        )
        .bind(run.status, run.stdout, run.stderr, run.exitCode, run.error, run.finishedAt, run.id)
        .run(),
    ).pipe(
      Effect.asVoid,
      Effect.mapError((message) => new RunStorageError({ message })),
    ),
  list: (automationId) =>
    withRaw(() => {
      const statement =
        automationId === undefined
          ? raw.prepare(`SELECT ${RUN_COLUMNS} FROM runs ORDER BY started_at DESC LIMIT 100`)
          : raw
              .prepare(
                `SELECT ${RUN_COLUMNS} FROM runs WHERE automation_id = ? ORDER BY started_at DESC LIMIT 100`,
              )
              .bind(automationId);
      return statement.all<unknown>();
    }).pipe(
      Effect.mapError((message) => new RunStorageError({ message })),
      Effect.flatMap((result) =>
        decodeRows(RunRow, result.results, (message) => new RunStorageError({ message })),
      ),
    ),
  get: (id) =>
    withRaw(() =>
      raw.prepare(`SELECT ${RUN_COLUMNS} FROM runs WHERE id = ?`).bind(id).first<unknown>(),
    ).pipe(
      Effect.mapError((message) => new RunStorageError({ message })),
      Effect.flatMap((row) =>
        row === null
          ? Effect.succeed(undefined)
          : decodeRow(RunRow, row, (message) => new RunStorageError({ message })),
      ),
    ),
});

export const automationStoreD1 = (d1: QueryDatabaseClient) =>
  Layer.effect(
    AutomationStore,
    Effect.gen(function* () {
      const raw = yield* d1.raw;
      return makeD1AutomationStore(raw);
    }),
  );

export const runStoreD1 = (d1: QueryDatabaseClient) =>
  Layer.effect(
    RunStore,
    Effect.gen(function* () {
      const raw = yield* d1.raw;
      return makeD1RunStore(raw);
    }),
  );
