/**
 * How a worker reaches Kubernetes for `runtime: "sandbox"`, read from the
 * `AUTO_SANDBOX_*` environment. A worker without `AUTO_SANDBOX_NAMESPACE` has
 * no sandbox settings and refuses `sandbox`.
 */
import { Config, Duration, Option, Schema } from "effect";

export type SandboxSettings = {
  /** The namespace every sandbox pod is made in. */
  readonly namespace: string;
  /** The kubectl context; kubectl's current one when null. */
  readonly context: string | null;
  /** The pod's `runtimeClassName` (`gvisor` for GKE Sandbox); null leaves it out and isolates nothing. */
  readonly runtimeClass: string | null;
  /** The longest a pod may take to run, node scale-up and image pull included. */
  readonly startTimeout: Duration.Duration;
  /** CPU, memory and ephemeral storage when the config names none, as Kubernetes quantities. */
  readonly cpu: string;
  readonly memory: string;
  readonly disk: string;
  /** The longest one short kubectl command (get, create, delete, a small write) may take. */
  readonly kubectlTimeout: Duration.Duration;
  /** The longest copying the workspace in, or the state dir out, may take. */
  readonly copyTimeout: Duration.Duration;
};

/** A Kubernetes namespace: an RFC 1123 label. */
const Namespace = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/, {
      message: "a namespace is lowercase letters, digits and '-', at most 63 characters",
    }),
  ),
);

/** A Kubernetes resource quantity such as `500m`, `2`, `512Mi` or `10Gi`. */
export const Quantity = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^\d+(\.\d+)?(m|k|Ki|M|Mi|G|Gi|T|Ti)?$/, {
      message: "a Kubernetes quantity such as 500m, 2, 512Mi or 10Gi",
    }),
  ),
);

/** `none` turns the runtime class off: a local cluster (kind) has no gVisor. */
const NO_RUNTIME_CLASS = "none";

/** A RuntimeClass name (an RFC 1123 subdomain), or `none`. */
const RuntimeClassName = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/, {
      message: 'a RuntimeClass name such as "gvisor", or "none"',
    }),
  ),
);

/** The sandbox settings, or null when `AUTO_SANDBOX_NAMESPACE` is unset. */
export const sandboxSettingsConfig: Config.Config<SandboxSettings | null> = Config.all({
  namespace: Config.option(Config.schema(Namespace, "AUTO_SANDBOX_NAMESPACE")),
  context: Config.option(Config.String("AUTO_SANDBOX_KUBE_CONTEXT")),
  runtimeClass: Config.schema(RuntimeClassName, "AUTO_SANDBOX_RUNTIME_CLASS").pipe(
    Config.withDefault("gvisor"),
  ),
  startTimeout: Config.Duration("AUTO_SANDBOX_START_TIMEOUT").pipe(
    Config.withDefault(Duration.minutes(10)),
  ),
  cpu: Config.schema(Quantity, "AUTO_SANDBOX_CPU").pipe(Config.withDefault("1")),
  memory: Config.schema(Quantity, "AUTO_SANDBOX_MEMORY").pipe(Config.withDefault("2Gi")),
  disk: Config.schema(Quantity, "AUTO_SANDBOX_DISK").pipe(Config.withDefault("10Gi")),
}).pipe(
  Config.map((read): SandboxSettings | null =>
    Option.match(read.namespace, {
      onNone: () => null,
      onSome: (namespace) => ({
        namespace,
        context: Option.getOrNull(read.context),
        runtimeClass: read.runtimeClass === NO_RUNTIME_CLASS ? null : read.runtimeClass,
        startTimeout: read.startTimeout,
        cpu: read.cpu,
        memory: read.memory,
        disk: read.disk,
        kubectlTimeout: Duration.minutes(1),
        copyTimeout: Duration.minutes(15),
      }),
    }),
  ),
);
