/**
 * What `auto init` writes into `<dir>/<autoDir>`: the config, the workflow, a
 * sample event for `auto run --event`, and an automation spec for
 * `auto automations apply -f` (plus, for Sentry, a webhook body for
 * `auto trigger --secret-env`). The config needs no SDK import.
 */
export const TEMPLATES = ["http", "sentry-fix"] as const;
type Template = (typeof TEMPLATES)[number];

type TemplateInput = {
  readonly template: Template;
  /** The automation's name. */
  readonly name: string;
  /** The repository as the automation names it. */
  readonly repo: string;
  /** The `.auto` folder, relative to the repository. */
  readonly autoDir: string;
};

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** `word` as one shell word: as is when it is plain, else single-quoted. */
const shellWord = (word: string): string =>
  /^[\w./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;

const config = (autoDir: string, timeout: string) => `/**
 * Read by the executor (and \`auto validate\`) before every run. \`run\` and
 * \`setup\` run from the repository root.
 */
export default {
  runtime: "process",
  run: ${JSON.stringify(`bun run ${shellWord(`${autoDir}/workflow.ts`)}`)},
  timeout: "${timeout}",
};
`;

const httpWorkflow = `/**
 * Runs once per trigger. The hook's JSON body is AUTO_EVENT; stdout and stderr
 * are the run's logs; the exit code is its result.
 */
const event: unknown = JSON.parse(process.env.AUTO_EVENT ?? "{}");

console.log(\`run \${process.env.AUTO_RUN_ID} attempt \${process.env.AUTO_ATTEMPT}\`);
console.log(\`event: \${JSON.stringify(event)}\`);
`;

const sentryWorkflow = `/**
 * Runs once per Sentry issue. AUTO_EVENT is the normalized issue
 * ({ source, issueId, shortId, project, url, environment, release, tags,
 * title, culprit, level }). Each phase records itself in AUTO_STATE_DIR when it is
 * done, so a resumed attempt (AUTO_ATTEMPT > 1) continues where the last one
 * stopped.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type SentryIssue = { readonly shortId?: string; readonly title?: string; readonly url?: string };

const issue: SentryIssue = JSON.parse(process.env.AUTO_EVENT ?? "{}");
const stateFile = join(process.env.AUTO_STATE_DIR ?? ".", "phases.json");
const done: Array<string> = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : [];

const phases: Array<readonly [string, () => void]> = [
  ["triage", () => console.log(\`issue \${issue.shortId}: \${issue.title} (\${issue.url})\`)],
  ["reproduce", () => console.log("write a test that fails for the reported reason")],
  ["fix", () => console.log("change the code until that test passes")],
  ["publish", () => console.log("open a draft PR that links the issue")],
];

for (const [name, run] of phases) {
  if (done.includes(name)) {
    console.log(\`\${name}: done in an earlier attempt\`);
    continue;
  }
  console.log(\`\${name}: start\`);
  run();
  done.push(name);
  writeFileSync(stateFile, JSON.stringify(done));
}
`;

const sentryEvent = {
  source: "sentry",
  issueId: "4500000001",
  shortId: "PAT-CM-1",
  project: "pat-cm",
  url: "https://sentry.io/organizations/example/issues/4500000001/",
  environment: "ci-v2",
  release: "0000000000000000000000000000000000000000",
  tags: { branch: "main", service: "context-manager" },
  title: "TypeError: Cannot read properties of undefined",
  culprit: "handler(src/index.ts)",
  level: "error",
};

/** An issue webhook as Sentry posts it: the trigger normalizes it into the event above. */
const sentryWebhook = {
  action: "created",
  installation: { uuid: "00000000-0000-0000-0000-000000000000" },
  data: {
    issue: {
      id: sentryEvent.issueId,
      shortId: sentryEvent.shortId,
      title: sentryEvent.title,
      culprit: sentryEvent.culprit,
      level: "error",
      status: "unresolved",
      project: { slug: sentryEvent.project },
      permalink: sentryEvent.url,
    },
  },
  actor: { type: "application", id: "sentry", name: "Sentry" },
};

/** File name (inside `autoDir`) → content. */
export const templateFiles = (input: TemplateInput): ReadonlyArray<readonly [string, string]> => {
  const base = { name: input.name, repo: input.repo, autoDir: input.autoDir };
  switch (input.template) {
    case "http":
      return [
        ["auto.config.ts", config(input.autoDir, "60s")],
        ["workflow.ts", httpWorkflow],
        ["event.json", json({ name: "auto" })],
        ["automation.json", json({ ...base, trigger: { kind: "http" } })],
      ];
    case "sentry-fix":
      return [
        ["auto.config.ts", config(input.autoDir, "3h")],
        ["workflow.ts", sentryWorkflow],
        ["event.json", json(sentryEvent)],
        [
          "automation.json",
          json({
            ...base,
            secrets: ["SENTRY_AUTH_TOKEN"],
            dedupe: "active-or-succeeded",
            trigger: {
              kind: "sentry",
              clientSecret: "SENTRY_CLIENT_SECRET",
              authToken: "SENTRY_AUTH_TOKEN",
              filters: { on: ["created"], levels: ["error", "fatal"] },
            },
          }),
        ],
        ["sentry-webhook.json", json(sentryWebhook)],
      ];
  }
};
