/**
 * A sandbox run's pod: its name and labels, the manifest it is made from, the
 * env file the steps source, and how its status is read while it starts.
 * Pure, so every field is checked by a unit test.
 */
import type { ContainerResources } from "@auto/sdk";
import { Duration, Result, Schema } from "effect";
import type { RunId } from "../../domain/Ids.ts";

export const RUN_LABEL = "auto.run";
export const WORKER_LABEL = "auto.worker";
export const MANAGED_BY_LABEL = "app.kubernetes.io/managed-by";
export const MANAGED_BY = "auto";

/** The pod's one container; `kubectl exec -c` names it. */
export const CONTAINER = "sandbox";

/** A memory volume holding the env file, mounted where no workflow path is. */
export const ENV_DIR = "/run/auto";
export const ENV_FILE = `${ENV_DIR}/env`;

/** `auto-run-<id>-<attempt>`: the run id with `-` for `_`, a valid pod name (an RFC 1123 subdomain). */
export const podName = (runId: RunId, attempt: number): string =>
  `auto-${runId.replace(/_/g, "-")}-${attempt}`;

/**
 * The worker id as a label value: at most 63 of `[A-Za-z0-9_.-]`, starting and
 * ending with a letter or digit. The janitor finds its pods by the same value.
 */
export const workerLabelValue = (workerId: string): string => {
  const value = workerId
    .replace(/[^A-Za-z0-9_.-]/g, "-")
    .slice(0, 63)
    .replace(/^[^A-Za-z0-9]+/, "")
    .replace(/[^A-Za-z0-9]+$/, "");
  return value === "" ? "worker" : value;
};

/** `cpus` from the config as millicores. */
export const cpuQuantity = (cpus: number): string => `${Math.max(1, Math.round(cpus * 1000))}m`;

/** A Docker-style size (`12g`, `512m`, `100k`, bytes) as a Kubernetes quantity (`12Gi`, `512Mi`, …). */
export const memoryQuantity = (memory: string): string => {
  const match = /^(\d+)([kmg]?)$/i.exec(memory.trim());
  if (match === null) return memory;
  const [, amount = "", unit = ""] = match;
  const suffix = { "": "", k: "Ki", m: "Mi", g: "Gi" }[unit.toLowerCase()] ?? "";
  return `${amount}${suffix}`;
};

export type PodSpecInput = {
  readonly name: string;
  readonly namespace: string;
  readonly runId: RunId;
  readonly workerId: string;
  readonly image: string;
  /** Null leaves `runtimeClassName` out: the pod is then not sandboxed. */
  readonly runtimeClass: string | null;
  readonly resources: ContainerResources | undefined;
  /** What the config does not set. */
  readonly defaults: { readonly cpu: string; readonly memory: string; readonly disk: string };
  /** Host paths mounted as empty dirs at the same path: the workspace, the state dir, the mirror. */
  readonly mounts: ReadonlyArray<string>;
  /** Past this the kubelet stops the pod, so one a crashed worker left does not run on. */
  readonly activeDeadline: Duration.Duration;
};

/** The pod's manifest, as `kubectl create -f -` reads it. */
export const podManifest = (input: PodSpecInput) => {
  const labels = {
    [RUN_LABEL]: input.runId,
    [WORKER_LABEL]: workerLabelValue(input.workerId),
    [MANAGED_BY_LABEL]: MANAGED_BY,
  };
  const cpu =
    input.resources?.cpus === undefined ? input.defaults.cpu : cpuQuantity(input.resources.cpus);
  const memory =
    input.resources?.memory === undefined
      ? input.defaults.memory
      : memoryQuantity(input.resources.memory);
  // Requests equal to limits: GKE Sandbox enforces limits only then (and Autopilot sets them so).
  const limits = { cpu, memory, "ephemeral-storage": input.defaults.disk };
  // A parent's mount first, so a nested path (a state root inside a local repo) is not hidden by it.
  const mounts = [...new Set(input.mounts)].toSorted((a, b) => a.length - b.length);
  const volumes = mounts.map((path, index) => ({ name: `dir-${index}`, path }));
  return {
    apiVersion: "v1",
    kind: "Pod",
    metadata: { name: input.name, namespace: input.namespace, labels },
    spec: {
      ...(input.runtimeClass === null ? {} : { runtimeClassName: input.runtimeClass }),
      restartPolicy: "Never",
      // The pod talks to nothing in the cluster: no service-account token, no service env.
      automountServiceAccountToken: false,
      enableServiceLinks: false,
      // The container's main process only waits.
      terminationGracePeriodSeconds: 2,
      activeDeadlineSeconds: Math.ceil(Duration.toSeconds(input.activeDeadline)),
      containers: [
        {
          name: CONTAINER,
          image: input.image,
          command: ["tail", "-f", "/dev/null"],
          resources: { requests: limits, limits },
          volumeMounts: [
            ...volumes.map((volume) => ({ name: volume.name, mountPath: volume.path })),
            { name: "env", mountPath: ENV_DIR },
          ],
        },
      ],
      volumes: [
        ...volumes.map((volume) => ({ name: volume.name, emptyDir: {} })),
        { name: "env", emptyDir: { medium: "Memory", sizeLimit: "1Mi" } },
      ],
    },
  };
};

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** `'value'` for `sh`, any bytes but NUL. */
export const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

/** The env as `export KEY='value'` lines for the steps to source; a key `sh` cannot name fails. */
export const envScript = (env: Readonly<Record<string, string>>): Result.Result<string, string> => {
  const bad = Object.keys(env).find((key) => !ENV_NAME.test(key));
  if (bad !== undefined) {
    return Result.fail(`env ${JSON.stringify(bad)} is not a name the sandbox's shell can export`);
  }
  return Result.succeed(
    Object.entries(env)
      .map(([key, value]) => `export ${key}=${shellQuote(value)}\n`)
      .join(""),
  );
};

/** Run as `sh -c STEP_SCRIPT auto-step <workdir> <command>`: the env file, then the step in the workspace. */
export const STEP_SCRIPT = `. ${ENV_FILE} && cd "$1" && exec sh -c "$2"`;

/** Writes stdin to the env file, readable by the pod's user alone. */
export const WRITE_ENV_SCRIPT = `umask 077 && cat > ${ENV_FILE}`;

const Waiting = Schema.Struct({
  reason: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
});

const Terminated = Schema.Struct({
  reason: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  exitCode: Schema.optional(Schema.Number),
});

/** The part of a pod `kubectl get -o json` answers that its start is judged by. */
export const PodObject = Schema.Struct({
  status: Schema.optional(
    Schema.Struct({
      phase: Schema.optional(Schema.String),
      reason: Schema.optional(Schema.String),
      message: Schema.optional(Schema.String),
      conditions: Schema.optional(
        Schema.Array(
          Schema.Struct({
            type: Schema.String,
            status: Schema.String,
            reason: Schema.optional(Schema.String),
            message: Schema.optional(Schema.String),
          }),
        ),
      ),
      containerStatuses: Schema.optional(
        Schema.Array(
          Schema.Struct({
            name: Schema.String,
            ready: Schema.optional(Schema.Boolean),
            state: Schema.optional(
              Schema.Struct({
                waiting: Schema.optional(Waiting),
                running: Schema.optional(Schema.Unknown),
                terminated: Schema.optional(Terminated),
              }),
            ),
          }),
        ),
      ),
    }),
  ),
});
export type PodObject = typeof PodObject.Type;

export type PodPhase =
  | { readonly _tag: "running" }
  | { readonly _tag: "pending"; readonly message: string }
  | { readonly _tag: "failed"; readonly message: string };

/** Waiting reasons that will not pass by waiting longer. */
const FATAL_WAITING = new Set([
  "ErrImagePull",
  "ImagePullBackOff",
  "InvalidImageName",
  "ErrImageNeverPull",
  "CreateContainerConfigError",
  "CreateContainerError",
  "RunContainerError",
]);

const describe = (reason: string | undefined, message: string | undefined): string =>
  [reason, message].filter((part) => part !== undefined && part !== "").join(": ");

/** Where a starting pod is: running (its container up), failed for good, or pending with why. */
export const podPhase = (pod: PodObject): PodPhase => {
  const status = pod.status;
  const phase = status?.phase ?? "Pending";
  const container = status?.containerStatuses?.find((entry) => entry.name === CONTAINER);
  const terminated = container?.state?.terminated;
  if (phase === "Failed" || phase === "Succeeded" || terminated !== undefined) {
    const reason =
      describe(terminated?.reason, terminated?.message) ||
      describe(status?.reason, status?.message) ||
      `the pod is ${phase}`;
    return { _tag: "failed", message: reason };
  }
  const waiting = container?.state?.waiting;
  if (waiting?.reason !== undefined && FATAL_WAITING.has(waiting.reason)) {
    return { _tag: "failed", message: describe(waiting.reason, waiting.message) };
  }
  if (phase === "Running" && container?.state?.running !== undefined) return { _tag: "running" };
  const unscheduled = status?.conditions?.find(
    (condition) => condition.type === "PodScheduled" && condition.status === "False",
  );
  const message =
    describe(waiting?.reason, waiting?.message) ||
    describe(unscheduled?.reason, unscheduled?.message) ||
    `the pod is ${phase}`;
  return { _tag: "pending", message };
};
