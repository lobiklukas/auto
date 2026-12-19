import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, Path, Schema } from "effect";
import { Automations } from "../../core/automations.ts";
import { Automation } from "../../domain/Automation.ts";
import { HookResponse } from "../../domain/Delivery.ts";
import { cliTestLayer, ErrorOutput, jsonOf, runAuto } from "../testing.ts";

const ApplyOutput = Schema.Struct({
  action: Schema.Literals(["created", "updated", "unchanged"]),
  automation: Automation,
});
const SecretsOutput = Schema.Struct({
  automation: Schema.String,
  secrets: Automation.fields.secrets,
});

const writeSpec = Effect.fn("test.writeSpec")(function* (spec: unknown) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "auto-spec-" });
  const file = path.join(dir, "automation.json");
  yield* fs.writeFileString(file, JSON.stringify(spec));
  return file;
});

const setSecret = (name: string, value: string) =>
  runAuto(["secrets", "set", name], { stdin: `${value}\n` });

describe("auto automations", () => {
  it.effect("apply creates by name, then reports unchanged, then updates to match the spec", () =>
    Effect.gen(function* () {
      yield* setSecret("GH_TOKEN", "ghp_example");
      const spec = {
        name: "hello",
        repo: "examples/hello-auto",
        env: [{ key: "GREETING", value: "hola" }],
        secrets: ["GH_TOKEN"],
      };
      const file = yield* writeSpec(spec);

      const created = jsonOf(ApplyOutput, yield* runAuto(["automations", "apply", "-f", file]));
      assert.strictEqual(created.action, "created");
      assert.deepStrictEqual(created.automation.secrets, [{ secret: "GH_TOKEN" }]);
      assert.strictEqual(created.automation.concurrency, 1);

      const again = jsonOf(ApplyOutput, yield* runAuto(["automations", "apply", "-f", file]));
      assert.deepStrictEqual(again, { action: "unchanged", automation: created.automation });

      const changed = yield* writeSpec({ ...spec, secrets: [], concurrency: 2 });
      const updated = jsonOf(ApplyOutput, yield* runAuto(["automations", "apply", "-f", changed]));
      assert.strictEqual(updated.action, "updated");
      assert.strictEqual(updated.automation.id, created.automation.id);
      assert.deepStrictEqual([updated.automation.secrets, updated.automation.concurrency], [[], 2]);
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("apply reads the spec from stdin and reports a spec the server refuses as usage", () =>
    Effect.gen(function* () {
      const refused = yield* runAuto(["automations", "apply", "-f", "-"], {
        stdin: JSON.stringify({ name: "x", repo: "r", secrets: ["MISSING"] }),
      });
      assert.strictEqual(refused.exitCode, 2);
      assert.deepStrictEqual(jsonOf(ErrorOutput, refused, "stderr"), {
        error: "unknown secret: MISSING",
        code: "InvalidAutomation",
      });

      const malformed = yield* runAuto(["automations", "apply", "-f", "-"], {
        stdin: JSON.stringify({ name: "x" }),
      });
      assert.strictEqual(malformed.exitCode, 2);
      assert.strictEqual(jsonOf(ErrorOutput, malformed, "stderr").code, "InvalidInput");
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("get and delete take an id or a name; a missing one exits 3", () =>
    Effect.gen(function* () {
      const file = yield* writeSpec({ name: "hello", repo: "examples/hello-auto" });
      const { automation } = jsonOf(
        ApplyOutput,
        yield* runAuto(["automations", "apply", "-f", file]),
      );
      const byName = jsonOf(Automation, yield* runAuto(["automations", "get", "hello"]));
      const byId = jsonOf(Automation, yield* runAuto(["automations", "get", automation.id]));
      assert.deepStrictEqual([byName, byId], [automation, automation]);

      assert.strictEqual((yield* runAuto(["automations", "delete", "hello"])).exitCode, 0);
      const missing = yield* runAuto(["automations", "get", "hello"]);
      assert.strictEqual(missing.exitCode, 3);
      assert.strictEqual(jsonOf(ErrorOutput, missing, "stderr").code, "NotFound");
      assert.strictEqual((yield* runAuto(["automations", "get", automation.id])).exitCode, 3);
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("get prints the notify rule on a terminal", () =>
    Effect.gen(function* () {
      yield* setSecret("SLACK_WEBHOOK", "https://hooks.slack.example/services/T/B/X");
      const file = yield* writeSpec({
        name: "hello",
        repo: "examples/hello-auto",
        notify: { secret: "SLACK_WEBHOOK", on: ["failed", "interrupted"] },
      });
      yield* runAuto(["automations", "apply", "-f", file]);
      const shown = yield* runAuto(["automations", "get", "hello"], { tty: true });
      assert.match(shown.stdout, /^notify: +SLACK_WEBHOOK on failed, interrupted$/m);

      const off = yield* writeSpec({ name: "hello", repo: "examples/hello-auto" });
      yield* runAuto(["automations", "apply", "-f", off]);
      const without = yield* runAuto(["automations", "get", "hello"], { tty: true });
      assert.match(without.stdout, /^notify: +off$/m);
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("get prints a schedule trigger's cron and timezone", () =>
    Effect.gen(function* () {
      const file = yield* writeSpec({
        name: "nightly",
        repo: "r",
        trigger: { kind: "schedule", cron: "0 3 * * *", timezone: "Europe/Berlin" },
      });
      yield* runAuto(["automations", "apply", "-f", file]);
      const shown = yield* runAuto(["automations", "get", "nightly"], { tty: true });
      assert.match(shown.stdout, /^trigger: +schedule \(0 3 \* \* \*, Europe\/Berlin\)$/m);

      const utcFile = yield* writeSpec({
        name: "nightly",
        repo: "r",
        trigger: { kind: "schedule", cron: "0 3 * * *" },
      });
      yield* runAuto(["automations", "apply", "-f", utcFile]);
      const utcShown = yield* runAuto(["automations", "get", "nightly"], { tty: true });
      assert.match(utcShown.stdout, /^trigger: +schedule \(0 3 \* \* \*, UTC\)$/m);
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("secrets --add and --remove change the bindings, and only when they differ", () =>
    Effect.gen(function* () {
      yield* setSecret("A_TOKEN", "a");
      yield* setSecret("B_TOKEN", "b");
      const file = yield* writeSpec({ name: "hello", repo: "r", secrets: ["A_TOKEN"] });
      yield* runAuto(["automations", "apply", "-f", file]);

      const changed = yield* runAuto([
        "automations",
        "secrets",
        "hello",
        "--add",
        "B_TOKEN",
        "--remove",
        "A_TOKEN",
      ]);
      assert.deepStrictEqual(jsonOf(SecretsOutput, changed).secrets, [{ secret: "B_TOKEN" }]);
      const twice = yield* runAuto([
        ...["automations", "secrets", "hello"],
        ...["--add", "A_TOKEN", "--add", "A_TOKEN"],
      ]);
      assert.deepStrictEqual(jsonOf(SecretsOutput, twice).secrets, [
        { secret: "B_TOKEN" },
        { secret: "A_TOKEN" },
      ]);

      const unknown = yield* runAuto(["automations", "secrets", "hello", "--add", "NOPE"]);
      assert.strictEqual(unknown.exitCode, 2);
      const shown = yield* runAuto(["automations", "secrets", "hello"], { tty: true });
      assert.strictEqual(shown.stdout, "B_TOKEN, A_TOKEN\n");
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("list prints a table on a terminal and JSON otherwise", () =>
    Effect.gen(function* () {
      const file = yield* writeSpec({ name: "hello", repo: "examples/hello-auto" });
      yield* runAuto(["automations", "apply", "-f", file]);
      const human = yield* runAuto(["automations", "list"], { tty: true });
      const [header, row] = human.stdout.trimEnd().split("\n");
      assert.match(header ?? "", /^ID\s+NAME\s+TRIGGER\s+ENABLED\s+REPO$/);
      assert.match(row ?? "", /^aut_\w+\s+hello\s+http\s+true\s+examples\/hello-auto$/);
      const forced = yield* runAuto(["automations", "list", "--json"], { tty: true });
      assert.strictEqual(jsonOf(Schema.Array(Automation), forced).length, 1);
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("a name two automations share is refused (2): lookups and apply need an id", () =>
    Effect.gen(function* () {
      const automations = yield* Automations;
      const first = yield* automations.create({ name: "twin", repo: "r" });
      const second = yield* automations.create({ name: "twin", repo: "r" });

      const got = yield* runAuto(["automations", "get", "twin"]);
      assert.strictEqual(got.exitCode, 2);
      const error = jsonOf(ErrorOutput, got, "stderr");
      assert.strictEqual(error.code, "InvalidInput");
      assert.match(error.error, /^2 automations are named twin; use an id: /);
      assert.include(error.error, first.id);
      assert.include(error.error, second.id);

      const applied = yield* runAuto(["automations", "apply", "-f", "-"], {
        stdin: JSON.stringify({ name: "twin", repo: "r" }),
      });
      assert.strictEqual(applied.exitCode, 2);
      assert.match(jsonOf(ErrorOutput, applied, "stderr").error, /apply needs a unique name/);
    }).pipe(Effect.provide(cliTestLayer())),
  );

  it.effect("run queues a manual run with the event, deduplicated by --dedupe-key", () =>
    Effect.gen(function* () {
      yield* (yield* Automations).create({ name: "hello", repo: "r" });
      const event = { issue: "PAT-CM-C" };
      const run = (...flags: ReadonlyArray<string>) =>
        runAuto(["automations", "run", "hello", "--event", "-", ...flags], {
          stdin: JSON.stringify(event),
        });

      const first = jsonOf(HookResponse, yield* run("--dedupe-key", "sentry:1"));
      assert.deepStrictEqual(
        [first.delivery.source, first.delivery.status, first.run?.event, first.run?.dedupeKey],
        ["manual", "accepted", event, "sentry:1"],
      );
      const again = jsonOf(HookResponse, yield* run("--dedupe-key", "sentry:1"));
      assert.strictEqual(again.run?.id, first.run?.id);
      const keyless = jsonOf(HookResponse, yield* run());
      assert.notStrictEqual(keyless.run?.id, first.run?.id);

      const human = yield* runAuto(["automations", "run", "hello", "--event", "-"], {
        stdin: "{}",
        tty: true,
      });
      assert.match(human.stdout, /^delivery: +dlv_\w+\nstatus: +accepted\n/);
      const notJson = yield* runAuto(["automations", "run", "hello", "--event", "-"], {
        stdin: "{",
      });
      assert.deepStrictEqual(
        [notJson.exitCode, jsonOf(ErrorOutput, notJson, "stderr").code],
        [2, "InvalidInput"],
      );
    }).pipe(Effect.provide(cliTestLayer())),
  );
});
