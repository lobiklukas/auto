/** Shared D1 plumbing: run a statement as an Effect and decode its rows with Schema. */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/**
 * The part of D1's API the stores use. A Workers `D1Database` satisfies it, and
 * so does the SQLite stand-in the store tests run against.
 */
export type D1Statement = {
  bind(...values: unknown[]): D1Statement;
  all(): Promise<{ readonly results: ReadonlyArray<unknown> }>;
  first(): Promise<unknown>;
  run(): Promise<{ readonly meta: { readonly changes: number } }>;
};

export type D1Client = {
  prepare(query: string): D1Statement;
  /** Runs the statements as one transaction. */
  batch(
    statements: D1Statement[],
  ): Promise<ReadonlyArray<{ readonly results: ReadonlyArray<unknown> }>>;
};

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export type D1Query<E> = {
  readonly all: (statement: D1Statement) => Effect.Effect<ReadonlyArray<unknown>, E>;
  readonly first: (statement: D1Statement) => Effect.Effect<unknown, E>;
  /** Number of rows changed. */
  readonly run: (statement: D1Statement) => Effect.Effect<number, E>;
  /** One transaction; the rows of each statement. */
  readonly batch: (
    statements: ReadonlyArray<D1Statement>,
  ) => Effect.Effect<ReadonlyArray<ReadonlyArray<unknown>>, E>;
  readonly decode: <S extends Schema.ConstraintDecoder<unknown>>(
    schema: S,
    row: unknown,
  ) => Effect.Effect<S["Type"], E>;
  readonly decodeAll: <S extends Schema.ConstraintDecoder<unknown>>(
    schema: S,
    rows: ReadonlyArray<unknown>,
  ) => Effect.Effect<ReadonlyArray<S["Type"]>, E>;
  /** A value as its stored row (JSON columns as text, booleans as 0/1). */
  readonly encode: <T, I>(
    schema: Schema.ConstraintCodec<T, I, unknown, never>,
    value: T,
  ) => Effect.Effect<I, E>;
};

/** D1 calls whose failures (driver or decoding) become `onError(message)`. */
export const d1Query = <E>(raw: D1Client, onError: (message: string) => E): D1Query<E> => {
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
    all: (statement) => attempt(() => statement.all()).pipe(Effect.map((result) => result.results)),
    first: (statement) => attempt(() => statement.first()),
    run: (statement) =>
      attempt(() => statement.run()).pipe(Effect.map((result) => result.meta.changes)),
    batch: (statements) =>
      attempt(() => raw.batch([...statements])).pipe(
        Effect.map((results) => results.map((result) => result.results)),
      ),
    decode,
    decodeAll: (schema, rows) => Effect.forEach(rows, (row) => decode(schema, row)),
    encode: (schema, value) =>
      Schema.encodeEffect(schema)(value).pipe(
        Effect.mapError((issue) => onError(`unstorable value: ${issue.message}`)),
      ),
  };
};

/** `?, ?, ?` for an IN list. */
export const placeholders = (count: number): string =>
  Array.from({ length: count }, () => "?").join(", ");
