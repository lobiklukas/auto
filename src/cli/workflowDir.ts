/**
 * The arguments `init`, `validate` and `run` share: a repository root and the
 * `.auto` folder inside it, as an automation's `repo` and `autoDir` name them.
 */
import { Argument, Flag } from "effect/cli";
import { AutoDir, DEFAULT_AUTO_DIR } from "../domain/Automation.ts";

export const repoDirArgument = Argument.String("dir").pipe(
  Argument.withDescription("The repository (or local folder) root"),
);

export const autoDirFlag = Flag.String("auto-dir").pipe(
  Flag.withDescription("The folder holding auto.config.ts, relative to <dir>"),
  Flag.withSchema(AutoDir),
  Flag.withDefault(DEFAULT_AUTO_DIR),
);
