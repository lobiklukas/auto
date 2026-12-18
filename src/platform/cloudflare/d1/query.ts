/** Shared D1 plumbing: run a statement as an Effect and decode its rows with Schema. */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export type D1Query<E> = {
  readonly all: (statement: D1PreparedStatement) => Effect.Effect<ReadonlyArray<unknown>, E>;
  readonly first: (statement: D1PreparedStatement) => Effect.Effect<unknown, E>;
  /** Number of rows changed. */
  readonly run: (statement: D1PreparedStatement) => Effect.Effect<number, E>;
  /** One transaction; the rows of each statement. */
  readonly batch: (
    statements: ReadonlyArray<D1PreparedStatement>,
  ) => Effect.Effect<ReadonlyArray<ReadonlyArray<unknown>>, E>;
  readonly decode: <S extends Schema.ConstraintDecoder<unknown>>(
    schema: S,
    row: unknown,
  ) => Effect.Effect<S["Type"], E>;
  readonly decodeAll: <S extends Schema.ConstraintDecoder<unknown>>(
    schema: S,
    rows: ReadonlyArray<unknown>,
  ) => Effect.Effect<ReadonlyArray<S["Type"]>, E>;
};

/** D1 calls whose failures (driver or decoding) become `onError(message)`. */
export const d1Query = <E>(raw: D1Database, onError: (message: string) => E): D1Query<E> => {
  const attempt = <A>(run: () => Promise<A>): Effect.Effect<A, E> =>
    Effect.tryPromise({ try: run, catch: (error) => onError(messageOf(error)) });
  const decode = <S extends Schema.ConstraintDecoder<unknown>>(
    schema: S,
    row: unknown,
  ): Effect.Effect<S["Type"], E> =>
    Schema.decodeUnknownEffect(schema)(row).pipe(
      Effect.mapError((issue) => onError(`unexpected row: ${issue.message}`)),
    );
  return {
    all: (statement) =>
      attempt(() => statement.all<unknown>()).pipe(Effect.map((result) => result.results)),
    first: (statement) => attempt(() => statement.first<unknown>()),
    run: (statement) =>
      attempt(() => statement.run()).pipe(Effect.map((result) => result.meta.changes)),
    batch: (statements) =>
      attempt(() => raw.batch<unknown>([...statements])).pipe(
        Effect.map((results) => results.map((result) => result.results)),
      ),
    decode,
    decodeAll: (schema, rows) => Effect.forEach(rows, (row) => decode(schema, row)),
  };
};

/** `?, ?, ?` for an IN list. */
export const placeholders = (count: number): string =>
  Array.from({ length: count }, () => "?").join(", ");
