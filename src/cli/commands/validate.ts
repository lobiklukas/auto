/** `auto validate`: loads and decodes `auto.config` exactly as the executor does. Runs nothing. */
import { AutoConfig } from "@auto/sdk";
import { Duration, Effect, Layer, Path, Schema } from "effect";
import { Command } from "effect/cli";
import { loadAutoConfig } from "../../executor/autoConfig.ts";
import { DockerCliLive } from "../../executor/docker/cli.ts";
import { KubectlLive } from "../../executor/kube/cli.ts";
import { Runtimes, RuntimesLive } from "../../executor/runtimes.ts";
import { localSettings } from "../localRun.ts";
import { emit, fields } from "../output.ts";
import { autoDirFlag, repoDirArgument } from "../workflowDir.ts";

export const validate = Command.make(
  "validate",
  { dir: repoDirArgument, autoDir: autoDirFlag },
  Effect.fn("cli.validate")(
    function* ({ dir, autoDir }) {
      const path = yield* Path.Path;
      const config = yield* loadAutoConfig(path.resolve(dir), autoDir);
      const runtimes = yield* Runtimes;
      const warnings = yield* runtimes.forConfig(config).pipe(
        Effect.match({
          onFailure: (unsupported): ReadonlyArray<string> => [unsupported.message],
          onSuccess: () => [],
        }),
      );
      // A config that just decoded always encodes; JSON shows it as the sdk writes it.
      const encoded = yield* Schema.encodeEffect(AutoConfig)(config).pipe(Effect.orDie);
      yield* emit({ dir, autoDir, config: encoded, warnings }, (result) =>
        fields([
          ["config", `${result.dir}/${result.autoDir}`],
          ["runtime", config.runtime],
          ["setup", config.setup ?? "-"],
          ["run", config.run],
          ["timeout", Duration.format(config.timeout)],
          ...result.warnings.map((warning) => ["warning", warning] as const),
        ]),
      );
    },
    Effect.provide(
      RuntimesLive.pipe(
        Layer.provide(Layer.merge(DockerCliLive, KubectlLive)),
        Layer.provideMerge(localSettings({ apiUrl: "", stateRoot: ".auto-state" })),
      ),
    ),
  ),
).pipe(
  Command.withDescription(
    "Load <dir>/<auto-dir>/auto.config.ts as the executor does and check it against the schema",
  ),
  Command.withExamples([
    { command: "auto validate .", description: "Check ./.auto/auto.config.ts" },
  ]),
);
