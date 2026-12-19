/**
 * `auto dev`'s watch loop: run a workflow once, then re-run on debounced
 * repository changes, interrupting a run that is still in flight. The loop
 * takes a stream of change signals so tests can drive it without a watcher.
 */
import { Duration, Effect, Fiber, FileSystem, Option, Path, Ref, Stream } from "effect";
import { WatchFailed } from "./failures.ts";

/** How long the repository must be quiet before a change triggers a rerun. */
const DEV_DEBOUNCE = Duration.millis(150);

/** The repository and state roots a change is judged against; both resolve against the current directory. */
export type DevRoots = {
  /** The repository root being watched. */
  readonly repoRoot: string;
  /** The parent of every run's `AUTO_STATE_DIR`: writes there never trigger a run. */
  readonly stateRoot: string;
};

/** Directories whose changes are never the workflow's source. */
const IGNORED_SEGMENTS: ReadonlySet<string> = new Set([
  "node_modules",
  ".git",
  ".auto-state",
  ".alchemy",
  "dist",
  ".verify",
]);

/** Editor swap and backup suffixes that are never a real edit. */
const IGNORED_SUFFIXES: ReadonlyArray<string> = ["~", ".swp", ".swo", ".swx", ".tmp"];

/** Whether `relative` (from `Path.relative`) leaves the root it is relative to. */
const isOutside = (path: Path.Path, relative: string): boolean =>
  relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);

/** Whether `candidate` is `root` itself or below it. */
const isWithin = (path: Path.Path, root: string, candidate: string): boolean =>
  !isOutside(path, path.relative(root, candidate));

/** A watch event's path, as `FileSystem.watch` reports it (relative to the watched directory) or absolute. */
const resolveWatchPath = (path: Path.Path, repoRoot: string, changed: string): string =>
  path.isAbsolute(changed) ? path.normalize(changed) : path.resolve(repoRoot, changed);

/**
 * Whether a watch event for `changed` can be ignored before it signals a
 * rerun: the state root and build/tool directories, editor swap files, and
 * events outside `repoRoot`.
 */
export const isIgnoredWatchPath = (path: Path.Path, roots: DevRoots, changed: string): boolean => {
  const repoRoot = path.resolve(roots.repoRoot);
  const resolved = resolveWatchPath(path, repoRoot, changed);
  if (isWithin(path, path.resolve(roots.stateRoot), resolved)) return true;
  const relative = path.relative(repoRoot, resolved);
  if (relative === "" || isOutside(path, relative)) return true;
  const segments = relative.split(path.sep);
  if (segments.some((segment) => IGNORED_SEGMENTS.has(segment))) return true;
  const name = segments.at(-1) ?? "";
  return IGNORED_SUFFIXES.some((suffix) => name.endsWith(suffix));
};

export type RepositoryChangesOptions = {
  /** Called once the watcher is installed and can buffer events. */
  readonly onReady?: (() => void) | undefined;
};

const watchFailed = (repoRoot: string, message: string) =>
  new WatchFailed({ message: `could not watch "${repoRoot}" for changes: ${message}` });

/**
 * The repository's relevant changes as resolved paths. The repo root is
 * validated and the watcher installed when this effect runs; a watch failure
 * ends the stream with `WatchFailed`.
 */
export const repositoryChanges = (roots: DevRoots, options?: RepositoryChangesOptions) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const repoRoot = path.resolve(roots.repoRoot);
    const info = yield* fs
      .stat(repoRoot)
      .pipe(Effect.mapError((error) => watchFailed(repoRoot, error.message)));
    if (info.type !== "Directory") {
      return yield* watchFailed(repoRoot, "not a directory");
    }
    const watchOptions = {
      recursive: true,
      ...(options?.onReady === undefined ? {} : { onReady: options.onReady }),
    };
    return fs.watch(repoRoot, watchOptions).pipe(
      Stream.filterEffect((event) =>
        Effect.gen(function* () {
          if (isIgnoredWatchPath(path, roots, event.path)) return false;
          // An update for a path that no longer exists is watch noise (some platforms report
          // the watched root itself when installing the watcher), never an edit to rerun on.
          if (event._tag !== "Update") return true;
          const resolved = resolveWatchPath(path, repoRoot, event.path);
          return yield* fs
            .exists(resolved)
            .pipe(Effect.catchTag("PlatformError", () => Effect.succeed(false)));
        }),
      ),
      Stream.map((event) => resolveWatchPath(path, repoRoot, event.path)),
      Stream.mapError((error) => watchFailed(repoRoot, error.message)),
    );
  });

const defectMessage = (defect: unknown): string =>
  defect instanceof Error ? defect.message : String(defect);

export type DevLoopInput<A, E, R> = {
  /** Raw change signals, debounced and coalesced by the loop. */
  readonly changes: Stream.Stream<unknown, E, R>;
  /** Starts one run; its returned value is reported through `onResult`. */
  readonly runOnce: () => Effect.Effect<A, never, R>;
  /** Reports a run that finished, before the loop waits for another change. */
  readonly onResult: (result: A) => Effect.Effect<void, never, R>;
  /** Reports a defect from a run; the loop keeps running. */
  readonly onDefect: (message: string) => Effect.Effect<void, never, R>;
  /** Called once per debounced change, before its rerun starts; `interrupted` is true when a run was in flight. */
  readonly onChange: (interrupted: boolean) => Effect.Effect<void, never, R>;
  /** Quiet period before a change reruns; `DEV_DEBOUNCE` when omitted. */
  readonly debounce?: Duration.Duration | undefined;
};

/**
 * Runs `runOnce` immediately, then once per debounced change signal. A change
 * while a run is in flight interrupts that run (closing its scoped process or
 * container) before the next one starts, so two runs never run at once. The
 * returned effect ends when `changes` ends, or on interruption.
 */
export const devLoop = Effect.fn("cli.devLoop")(function* <A, E, R>(input: DevLoopInput<A, E, R>) {
  const currentRun = yield* Ref.make(Option.none<Fiber.Fiber<void>>());
  const inFlight = yield* Ref.make(false);

  const startRun = Effect.fn("cli.devLoop.startRun")(function* () {
    yield* Ref.set(inFlight, true);
    const fiber = yield* Effect.forkScoped(
      Effect.gen(function* () {
        const result = yield* input.runOnce();
        // A finished run is reported even if a change arrives while printing.
        yield* Effect.uninterruptible(
          Ref.set(inFlight, false).pipe(Effect.andThen(input.onResult(result))),
        );
      }).pipe(
        Effect.catchDefect((defect) => input.onDefect(defectMessage(defect))),
        Effect.ensuring(Ref.set(inFlight, false)),
      ),
    );
    yield* Ref.set(currentRun, Option.some(fiber));
  });

  const restart = Effect.fn("cli.devLoop.restart")(function* () {
    const interrupted = yield* Ref.get(inFlight);
    const previous = yield* Ref.getAndSet(currentRun, Option.none());
    if (Option.isSome(previous)) yield* Fiber.interrupt(previous.value);
    yield* input.onChange(interrupted);
    yield* startRun();
  });

  yield* Effect.scoped(
    Effect.gen(function* () {
      yield* startRun();
      yield* input.changes.pipe(
        Stream.debounce(input.debounce ?? DEV_DEBOUNCE),
        Stream.runForEach(() => restart()),
      );
    }),
  );
});
