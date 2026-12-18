/** `auto init`: scaffolds a workflow folder; files that already exist are kept. */
import { Effect, FileSystem, Path } from "effect";
import { Command, Flag } from "effect/cli";
import { DEFAULT_AUTO_DIR } from "../../domain/Automation.ts";
import { emit, table } from "../output.ts";
import { TEMPLATES, templateFiles } from "../templates.ts";
import { autoDirFlag, repoDirArgument } from "../workflowDir.ts";

/** The repository's name, plus the folder's when it is not the default `.auto`. */
const automationName = (repoName: string, autoDir: string, folderName: string): string =>
  autoDir === DEFAULT_AUTO_DIR ? repoName : `${repoName}-${folderName}`;

export const init = Command.make(
  "init",
  {
    dir: repoDirArgument,
    autoDir: autoDirFlag,
    template: Flag.Literals("template", TEMPLATES).pipe(
      Flag.withDescription("What to scaffold"),
      Flag.withDefault("http"),
    ),
  },
  Effect.fn("cli.init")(function* ({ dir, autoDir, template }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const target = path.join(dir, autoDir);
    yield* fs.makeDirectory(target, { recursive: true });
    const files = templateFiles({
      template,
      name: automationName(path.basename(path.resolve(dir)), autoDir, path.basename(autoDir)),
      repo: dir,
      autoDir,
    });
    const written = yield* Effect.forEach(files, ([name, content]) =>
      Effect.gen(function* () {
        const file = path.join(target, name);
        if (yield* fs.exists(file)) return { file, action: "kept" as const };
        yield* fs.writeFileString(file, content);
        return { file, action: "created" as const };
      }),
    );
    yield* emit({ template, dir: target, files: written }, (result) =>
      table(
        ["ACTION", "FILE"],
        result.files.map((file) => [file.action, file.file]),
      ),
    );
  }),
).pipe(
  Command.withDescription(
    "Scaffold <dir>/<auto-dir>: auto.config.ts, workflow.ts, a sample event.json and an automation.json spec",
  ),
  Command.withExamples([
    { command: "auto init .", description: "An http-triggered workflow in ./.auto" },
    {
      command: "auto init . --auto-dir .auto/sentry-fix --template sentry-fix",
      description: "A Sentry issue workflow",
    },
  ]),
);
