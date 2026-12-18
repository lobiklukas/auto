import { Effect, Layer, Schema } from "effect";
import { Command, Component, Head, UiSchema, Validation } from "effect/ui";
import { Html } from "effect/ui/html";
import { ApiClient } from "@/api";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { fieldDescriptionId, Input, inputClass } from "@/components/ui/input";
import { formatDuration, formatEvent, formatTimestamp } from "@/lib/format";
import {
  AUTO_DIR_PATTERN,
  Automation,
  AutomationInput,
  MAX_AUTOMATION_NAME_CHARS,
} from "../domain/Automation.ts";
import { AutomationId, RunId } from "../domain/Ids.ts";
import { Run, type RunStatus } from "../domain/Run.ts";

// FORM VALIDATION

const AutomationValidation = Validation.make({
  name: {
    required: "Name is required",
    rules: [
      Validation.Rule.pattern(/\S/, "Name is required"),
      Validation.Rule.maxLength(
        MAX_AUTOMATION_NAME_CHARS,
        `Name must be ${MAX_AUTOMATION_NAME_CHARS} characters or fewer`,
      ),
    ],
  },
  repo: {
    required: "Repository is required",
    rules: [Validation.Rule.pattern(/\S/, "Repository is required")],
  },
  autoDir: {
    rules: [
      Validation.Rule.pattern(AUTO_DIR_PATTERN, "Use a relative folder inside the repository"),
    ],
  },
});

type AutomationFormState = typeof AutomationValidation.State.Type;
const FormField = Schema.Literals(["name", "repo", "autoDir"]);
type FormField = typeof FormField.Type;

const emptyForm = (): AutomationFormState =>
  AutomationValidation.init({ name: "", repo: "", autoDir: ".auto" });

// MESSAGE

export const AppMessage = UiSchema.TaggedEnum({
  SucceededLoadAutomations: { automations: Schema.Array(Automation) },
  FailedLoadAutomations: { reason: Schema.String },
  ClickedRefreshAutomations: {},
  SucceededLoadRuns: { automationId: Schema.NullOr(AutomationId), runs: Schema.Array(Run) },
  FailedLoadRuns: { reason: Schema.String },
  ClickedRefreshRuns: {},
  ChangedRunFilter: { value: Schema.String },
  UpdatedField: { field: FormField, value: Schema.String },
  UpdatedEnvKey: { id: Schema.String, value: Schema.String },
  UpdatedEnvValue: { id: Schema.String, value: Schema.String },
  ClickedAddEnvRow: {},
  ClickedRemoveEnvRow: { id: Schema.String },
  SubmittedAutomationForm: {},
  SucceededCreateAutomation: { automation: Automation },
  FailedCreateAutomation: { reason: Schema.String },
  ClickedDeleteAutomation: { id: AutomationId },
  SucceededDeleteAutomation: { id: AutomationId },
  FailedDeleteAutomation: { reason: Schema.String },
  ClickedTriggerRun: { automationId: AutomationId },
  SucceededTriggerRun: { run: Run },
  FailedTriggerRun: { reason: Schema.String },
  ClickedRun: { id: RunId },
  SucceededLoadRun: { run: Run },
  FailedLoadRun: { reason: Schema.String },
});
type AppMessage = typeof AppMessage.Type;

// COMMANDS

export class LoadAutomations extends Command.Service<LoadAutomations>()("auto/LoadAutomations", {
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;
      return () =>
        client.listAutomations().pipe(
          Effect.match({
            onSuccess: (automations) => AppMessage.SucceededLoadAutomations({ automations }),
            onFailure: (error) => AppMessage.FailedLoadAutomations({ reason: error.message }),
          }),
        );
    }),
  );
}

export class LoadRuns extends Command.Service<LoadRuns>()("auto/LoadRuns", {
  args: { automationId: Schema.NullOr(AutomationId) },
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;
      return ({ automationId }) =>
        client.listRuns(automationId ?? undefined).pipe(
          Effect.match({
            onSuccess: (runs) => AppMessage.SucceededLoadRuns({ automationId, runs }),
            onFailure: (error) => AppMessage.FailedLoadRuns({ reason: error.message }),
          }),
        );
    }),
  );
}

export class CreateAutomation extends Command.Service<CreateAutomation>()("auto/CreateAutomation", {
  args: { input: AutomationInput },
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;
      return ({ input }) =>
        client.createAutomation(input).pipe(
          Effect.match({
            onSuccess: (automation) => AppMessage.SucceededCreateAutomation({ automation }),
            onFailure: (error) => AppMessage.FailedCreateAutomation({ reason: error.message }),
          }),
        );
    }),
  );
}

export class DeleteAutomation extends Command.Service<DeleteAutomation>()("auto/DeleteAutomation", {
  args: { id: AutomationId },
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;
      return ({ id }) =>
        client.deleteAutomation(id).pipe(
          Effect.match({
            onSuccess: () => AppMessage.SucceededDeleteAutomation({ id }),
            onFailure: (error) => AppMessage.FailedDeleteAutomation({ reason: error.message }),
          }),
        );
    }),
  );
}

export class TriggerRun extends Command.Service<TriggerRun>()("auto/TriggerRun", {
  args: { automationId: AutomationId },
  success: AppMessage,
  group: ["automationId"],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;
      return ({ automationId }) =>
        client.trigger(automationId, { name: "auto" }).pipe(
          Effect.match({
            onSuccess: (run) => AppMessage.SucceededTriggerRun({ run }),
            onFailure: (error) => AppMessage.FailedTriggerRun({ reason: error.message }),
          }),
        );
    }),
  );
}

export class LoadRun extends Command.Service<LoadRun>()("auto/LoadRun", {
  args: { id: RunId },
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;
      return ({ id }) =>
        client.getRun(id).pipe(
          Effect.match({
            onSuccess: (run) => AppMessage.SucceededLoadRun({ run }),
            onFailure: (error) => AppMessage.FailedLoadRun({ reason: error.message }),
          }),
        );
    }),
  );
}

// MODEL

const EnvRow = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
  value: Schema.String,
});
type EnvRow = typeof EnvRow.Type;

const AppModel = Schema.Struct({
  automations: Schema.Array(Automation),
  automationsError: Schema.NullOr(Schema.String),
  runs: Schema.Array(Run),
  runsError: Schema.NullOr(Schema.String),
  runFilter: Schema.NullOr(AutomationId),
  selectedRunId: Schema.NullOr(RunId),
  runDetail: Schema.NullOr(Run),
  form: AutomationValidation.State,
  envRows: Schema.Array(EnvRow),
  nextEnvRowId: Schema.Int,
  envError: Schema.NullOr(Schema.String),
  submitError: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String),
});
type AppModel = typeof AppModel.Type;

const initModel = (): AppModel => ({
  automations: [],
  automationsError: null,
  runs: [],
  runsError: null,
  runFilter: null,
  selectedRunId: null,
  runDetail: null,
  form: emptyForm(),
  envRows: [],
  nextEnvRowId: 0,
  envError: null,
  submitError: null,
  notice: null,
});

const validateEnvRows = (
  rows: ReadonlyArray<EnvRow>,
): {
  readonly rows: ReadonlyArray<{ readonly key: string; readonly value: string }>;
  readonly error: string | null;
} => {
  const trimmed = rows
    .map((row) => ({ key: row.key.trim(), value: row.value.trim() }))
    .filter((row) => row.key !== "" || row.value !== "");
  if (trimmed.some((row) => row.key === "")) {
    return { rows: trimmed, error: "Every environment variable needs a key." };
  }
  const keys = new Set(trimmed.map((row) => row.key));
  if (keys.size !== trimmed.length) {
    return { rows: trimmed, error: "Environment variable keys must be unique." };
  }
  return { rows: trimmed, error: null };
};

const changeField = (form: AutomationFormState, field: FormField, value: string) =>
  AutomationValidation.change(form, field, value);

// VIEW HELPERS

const statusLabel: Record<RunStatus, string> = {
  running: "Running",
  succeeded: "Succeeded",
  failed: "Failed",
};

const statusVariant: Record<RunStatus, BadgeVariant> = {
  running: "secondary",
  succeeded: "default",
  failed: "destructive",
};

const StatusBadge = <M>(h: Html.H<M>, status: RunStatus) =>
  Badge(h, { variant: statusVariant[status] })
    .attr("data-status", status)
    .children(statusLabel[status]);

const errorOf = (field: Validation.Field<string>): string | null =>
  field._tag === "Invalid" ? (field.errors[0] ?? null) : null;

const AutomationCard = (h: Html.H<AppMessage>, automation: Automation) => {
  const triggering = h.isRunning(TriggerRun, { automationId: automation.id });
  return h.article
    .class("rounded-xl border border-border bg-card p-4 shadow-card flex flex-col gap-3")
    .children(
      h.div.class("flex items-start justify-between gap-3").children(
        h.div
          .class("min-w-0")
          .children(
            h.h3.class("truncate text-base font-medium").children(automation.name),
            h.p
              .class("mt-1 break-all font-mono text-xs text-muted-foreground")
              .children(`${automation.repo} · ${automation.autoDir}`),
          ),
        h.div.class("flex shrink-0 gap-2").children(
          Button(h, {
            variant: "outline",
            size: "sm",
            props: { type: "button", disabled: triggering },
            onPress: AppMessage.ClickedTriggerRun({ automationId: automation.id }),
          })
            .attr("aria-busy", triggering ? "true" : undefined)
            .children(triggering ? "Running…" : "Run now"),
          Button(h, {
            variant: "destructive",
            size: "sm",
            props: { type: "button" },
            onPress: AppMessage.ClickedDeleteAutomation({ id: automation.id }),
          }).children("Delete"),
        ),
      ),
      h.div
        .class("flex flex-wrap items-center gap-2")
        .children(
          automation.env.length === 0
            ? h.span.class("text-xs text-muted-foreground").children("No environment variables")
            : automation.env.map((variable, index) =>
                h.span
                  .key(`${automation.id}-env-${index}`)
                  .children(
                    Badge(h, { variant: "outline" }).class("font-mono").children(variable.key),
                  ),
              ),
        ),
      h.div
        .class("flex items-center gap-2 rounded-lg bg-muted/60 px-3 py-2")
        .children(
          h.span.class("shrink-0 text-xs font-medium text-muted-foreground").children("Trigger"),
          h.code.class("break-all font-mono text-xs").children(`POST /hooks/${automation.id}`),
        ),
    );
};

const AutomationList = (h: Html.H<AppMessage>, model: AppModel) => {
  if (h.isRunning(LoadAutomations) && model.automations.length === 0) {
    return h.p.class("text-sm text-muted-foreground").children("Loading automations…");
  }
  if (model.automations.length === 0) {
    return Empty(h).children(
      Empty.Header(h).children(
        Empty.Title(h).children("No automations yet"),
        Empty.Description(h).children(
          "Create an automation to get a trigger endpoint and run history.",
        ),
      ),
    );
  }
  return h.ul
    .class("flex flex-col gap-3")
    .children(
      model.automations.map((automation) =>
        h.li
          .key(automation.id)
          .attr("data-automation-id", automation.id)
          .children(AutomationCard(h, automation)),
      ),
    );
};

const AutomationForm = (h: Html.H<AppMessage>, model: AppModel) => {
  const validated = AutomationValidation.validate(model.form);
  const nameError = errorOf(validated.fields.name);
  const repoError = errorOf(validated.fields.repo);
  const autoDirError = errorOf(validated.fields.autoDir);
  const formError = model.submitError ?? model.envError;
  const creating = h.isRunning(CreateAutomation);
  return h.form
    .attr("aria-label", "Create automation")
    .class("flex flex-col gap-4 rounded-xl border border-border bg-card p-5 shadow-card")
    .on("submit", AppMessage.SubmittedAutomationForm())
    .children(
      h.h2.class("text-lg font-medium").children("Create automation"),
      Input(h, {
        id: "automation-name",
        label: "Name",
        value: model.form.values.name,
        invalid: nameError !== null,
        hasExternalDescription: nameError !== null,
        onUpdate: (value) => AppMessage.UpdatedField({ field: "name", value }),
      }),
      nameError !== null &&
        h.p
          .attr("id", fieldDescriptionId("automation-name"))
          .class("text-sm text-destructive")
          .children(nameError),
      Input(h, {
        id: "automation-repo",
        label: "Repository",
        value: model.form.values.repo,
        invalid: repoError !== null,
        hasExternalDescription: repoError !== null,
        onUpdate: (value) => AppMessage.UpdatedField({ field: "repo", value }),
      }).attr("placeholder", "Local path or git URL"),
      repoError !== null &&
        h.p
          .attr("id", fieldDescriptionId("automation-repo"))
          .class("text-sm text-destructive")
          .children(repoError),
      Input(h, {
        id: "automation-auto-dir",
        label: "Workflow folder",
        value: model.form.values.autoDir,
        invalid: autoDirError !== null,
        hasExternalDescription: autoDirError !== null,
        onUpdate: (value) => AppMessage.UpdatedField({ field: "autoDir", value }),
      }).attr("placeholder", ".auto"),
      autoDirError !== null &&
        h.p
          .attr("id", fieldDescriptionId("automation-auto-dir"))
          .class("text-sm text-destructive")
          .children(autoDirError),
      h.div
        .class("flex flex-col gap-2")
        .attr("role", "group")
        .attr("aria-labelledby", "env-vars-label")
        .children(
          h.div.class("flex items-center justify-between gap-2").children(
            h.p
              .attr("id", "env-vars-label")
              .class("text-sm font-medium")
              .children("Environment variables"),
            Button(h, {
              variant: "outline",
              size: "sm",
              props: { type: "button" },
              onPress: AppMessage.ClickedAddEnvRow(),
            }).children("Add variable"),
          ),
          model.envRows.length === 0
            ? h.p.class("text-sm text-muted-foreground").children("No environment variables.")
            : h.div.class("flex flex-col gap-2").children(
                model.envRows.map((row, index) =>
                  h.div
                    .key(row.id)
                    .class("grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2")
                    .children(
                      h.input
                        .class(inputClass)
                        .attrs({
                          "aria-label": `Variable ${index + 1} key`,
                          placeholder: "KEY",
                        })
                        .value(row.key)
                        .on("input", ({ value }) =>
                          AppMessage.UpdatedEnvKey({ id: row.id, value }),
                        ),
                      h.input
                        .class(inputClass)
                        .attrs({
                          "aria-label": `Variable ${index + 1} value`,
                          placeholder: "value",
                        })
                        .value(row.value)
                        .on("input", ({ value }) =>
                          AppMessage.UpdatedEnvValue({ id: row.id, value }),
                        ),
                      Button(h, {
                        variant: "ghost",
                        size: "sm",
                        props: { type: "button" },
                        onPress: AppMessage.ClickedRemoveEnvRow({ id: row.id }),
                      }).children("Remove"),
                    ),
                ),
              ),
        ),
      formError !== null &&
        h.p.attr("role", "alert").class("text-sm text-destructive").children(formError),
      h.div
        .class("flex items-center gap-3")
        .children(
          Button(h, { props: { type: "submit", disabled: creating } }).children(
            creating ? "Creating…" : "Create automation",
          ),
        ),
    );
};

const RunList = (
  h: Html.H<AppMessage>,
  model: AppModel,
  automationName: (id: AutomationId) => string,
) => {
  if (h.isRunning(LoadRuns) && model.runs.length === 0) {
    return h.p.class("text-sm text-muted-foreground").children("Loading runs…");
  }
  if (model.runs.length === 0) {
    return Empty(h).children(
      Empty.Header(h).children(
        Empty.Title(h).children("No runs yet"),
        Empty.Description(h).children("Trigger an automation with “Run now” to see a run here."),
      ),
    );
  }
  return h.ul
    .class("flex flex-col gap-2")
    .attr("aria-label", "Run history")
    .children(
      model.runs.map((run) => {
        const selected = run.id === model.selectedRunId;
        return h.li.key(run.id).children(
          h.button
            .attr("type", "button")
            .attr("data-run-id", run.id)
            .attr("aria-pressed", selected ? "true" : "false")
            .class(
              "w-full rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
              selected ? "border-primary bg-primary/5" : "border-border bg-card hover:bg-muted/50",
            )
            .on("click", AppMessage.ClickedRun({ id: run.id }))
            .children(
              h.div
                .class("flex items-center justify-between gap-2")
                .children(
                  h.div
                    .class("flex min-w-0 items-center gap-2")
                    .children(
                      StatusBadge(h, run.status),
                      h.span
                        .class("truncate text-sm font-medium")
                        .children(automationName(run.automationId)),
                    ),
                  h.span
                    .class("shrink-0 font-mono text-xs text-muted-foreground")
                    .children(formatDuration(run.startedAt, run.finishedAt)),
                ),
              h.p
                .class("mt-1 font-mono text-xs text-muted-foreground")
                .children(formatTimestamp(run.startedAt)),
            ),
        );
      }),
    );
};

const RunDetail = (
  h: Html.H<AppMessage>,
  run: Run | undefined,
  automationName: (id: AutomationId) => string,
) => {
  if (run === undefined) {
    return h.section
      .attr("aria-label", "Run detail")
      .class("rounded-xl border border-border bg-card p-4 shadow-card")
      .children(
        h.h3.class("text-base font-medium").children("Run detail"),
        h.p
          .class("mt-2 text-sm text-muted-foreground")
          .children("Select a run to see its logs, exit code and event."),
      );
  }
  return h.section
    .attr("aria-label", "Run detail")
    .class("flex flex-col gap-4 rounded-xl border border-border bg-card p-4 shadow-card")
    .children(
      h.div
        .class("flex flex-wrap items-center justify-between gap-2")
        .children(
          h.div
            .class("min-w-0")
            .children(
              h.h3.class("truncate text-base font-medium").children("Run detail"),
              h.p.class("truncate font-mono text-xs text-muted-foreground").children(run.id),
            ),
          StatusBadge(h, run.status),
        ),
      h.dl
        .class("grid grid-cols-2 gap-x-4 gap-y-2 text-sm")
        .children(
          h.div.children(
            h.dt.class("text-muted-foreground").children("Automation"),
            h.dd.class("font-medium").children(automationName(run.automationId)),
          ),
          h.div.children(
            h.dt.class("text-muted-foreground").children("Started"),
            h.dd.class("font-mono").children(formatTimestamp(run.startedAt)),
          ),
          h.div.children(
            h.dt.class("text-muted-foreground").children("Duration"),
            h.dd.class("font-mono").children(formatDuration(run.startedAt, run.finishedAt)),
          ),
          h.div.children(
            h.dt.class("text-muted-foreground").children("Exit code"),
            h.dd.class("font-mono").children(run.exitCode === null ? "—" : String(run.exitCode)),
          ),
        ),
      run.error !== null &&
        h.p
          .attr("role", "alert")
          .class(
            "rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive",
          )
          .children(run.error),
      h.div.class("flex flex-col gap-1").children(
        h.h4.class("text-sm font-medium").children("stdout"),
        h.pre
          .attr("aria-label", "stdout")
          .class(
            "overflow-x-auto whitespace-pre-wrap break-words rounded-lg bg-muted/60 p-3 font-mono text-xs",
          )
          .children(run.stdout === "" ? "(empty)" : run.stdout),
      ),
      h.div.class("flex flex-col gap-1").children(
        h.h4.class("text-sm font-medium").children("stderr"),
        h.pre
          .attr("aria-label", "stderr")
          .class(
            "overflow-x-auto whitespace-pre-wrap break-words rounded-lg bg-muted/60 p-3 font-mono text-xs",
          )
          .children(run.stderr === "" ? "(empty)" : run.stderr),
      ),
      h.div
        .class("flex flex-col gap-1")
        .children(
          h.h4.class("text-sm font-medium").children("event"),
          h.pre
            .attr("aria-label", "event")
            .class(
              "overflow-x-auto whitespace-pre-wrap break-words rounded-lg bg-muted/60 p-3 font-mono text-xs",
            )
            .children(formatEvent(run.event)),
        ),
    );
};

const RunsSection = (h: Html.H<AppMessage>, model: AppModel) => {
  const automationName = (id: AutomationId): string =>
    model.automations.find((automation) => automation.id === id)?.name ?? id;
  const fromList = model.runs.find((run) => run.id === model.selectedRunId);
  const selectedRun =
    model.runDetail !== null && model.runDetail.id === model.selectedRunId
      ? model.runDetail
      : fromList;
  const refreshing = h.isRunning(LoadRuns);
  return h.section
    .attr("aria-label", "Runs")
    .class("flex flex-col gap-4")
    .children(
      h.div.class("flex flex-wrap items-center justify-between gap-3").children(
        h.h2.class("text-lg font-medium").children("Runs"),
        h.div.class("flex items-center gap-2").children(
          h.label
            .attr("for", "run-filter")
            .class("text-sm text-muted-foreground")
            .children("Filter by automation"),
          h.select
            .id("run-filter")
            .class("h-8 rounded-lg border border-border bg-card px-2 text-sm")
            .value(model.runFilter ?? "")
            .on("change", ({ value }) => AppMessage.ChangedRunFilter({ value }))
            .children(
              h.option
                .attr("value", "")
                .selected(model.runFilter === null)
                .children("All automations"),
              model.automations.map((automation) =>
                h.option
                  .key(automation.id)
                  .attr("value", automation.id)
                  .selected(model.runFilter === automation.id)
                  .children(automation.name),
              ),
            ),
          Button(h, {
            variant: "outline",
            size: "sm",
            props: { disabled: refreshing },
            onPress: AppMessage.ClickedRefreshRuns(),
          }).children(refreshing ? "Refreshing…" : "Refresh"),
        ),
      ),
      model.runsError !== null &&
        h.p.attr("role", "alert").class("text-sm text-destructive").children(model.runsError),
      h.div
        .class("grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]")
        .children(
          h.div.class("min-w-0").children(RunList(h, model, automationName)),
          h.div.class("min-w-0").children(RunDetail(h, selectedRun, automationName)),
        ),
    );
};

const appView = (h: Html.H<AppMessage>, model: AppModel) =>
  h.main.class("mx-auto flex min-h-screen max-w-6xl flex-col gap-8 px-6 py-10").children(
    h.header
      .class("flex flex-col gap-2")
      .children(
        h.p
          .class("font-mono text-xs uppercase tracking-[0.2em] text-muted-foreground")
          .children("automation orchestrator"),
        h.h1.class("text-3xl font-semibold tracking-tight").children("auto"),
        h.p
          .class("max-w-2xl text-sm text-muted-foreground")
          .children(
            "Trigger endpoint → workflow in ",
            h.code.class("font-mono text-foreground").children(".auto"),
            ". Create an automation, fire its webhook, and read the run output.",
          ),
      ),
    model.notice !== null &&
      h.p
        .attr("role", "status")
        .class("rounded-lg border border-border bg-card px-3 py-2 text-sm")
        .children(model.notice),
    h.div.class("grid gap-8 lg:grid-cols-2").children(
      h.section
        .attr("aria-label", "Automations")
        .class("flex flex-col gap-4")
        .children(
          h.div.class("flex items-center justify-between gap-3").children(
            h.h2.class("text-lg font-medium").children("Automations"),
            Button(h, {
              variant: "outline",
              size: "sm",
              props: { disabled: h.isRunning(LoadAutomations) },
              onPress: AppMessage.ClickedRefreshAutomations(),
            }).children(h.isRunning(LoadAutomations) ? "Refreshing…" : "Refresh"),
          ),
          model.automationsError !== null &&
            h.p
              .attr("role", "alert")
              .class("text-sm text-destructive")
              .children(model.automationsError),
          AutomationList(h, model),
        ),
      AutomationForm(h, model),
    ),
    RunsSection(h, model),
  );

// COMPONENT

const AppDef = Html.component({
  name: "App",
  model: AppModel,
  message: AppMessage,
});

/** The root as defined, requiring its Commands. Tests resolve them by hand. */
export const AppNoDeps = AppDef.make({
  init: ($) =>
    $.set(initModel()).run(LoadAutomations.make(), LoadRuns.make({ automationId: null })),
  update: {
    SucceededLoadAutomations: ($, { automations }) =>
      $.evolve({ automations, automationsError: null }),
    FailedLoadAutomations: ($, { reason }) => $.evolve({ automationsError: reason }),
    ClickedRefreshAutomations: ($) =>
      $.evolve({ automationsError: null, notice: null }).run(LoadAutomations.make()),
    SucceededLoadRuns: ($, { automationId, runs }) =>
      automationId === $.model.runFilter ? $.evolve({ runs, runsError: null }) : $.model,
    FailedLoadRuns: ($, { reason }) => $.evolve({ runsError: reason }),
    ClickedRefreshRuns: ($) =>
      $.evolve({ runsError: null }).run(LoadRuns.make({ automationId: $.model.runFilter })),
    ChangedRunFilter: ($, { value }) => {
      const decoded = Schema.decodeUnknownOption(AutomationId)(value);
      const nextFilter = decoded._tag === "Some" ? decoded.value : null;
      if (nextFilter === $.model.runFilter) return $.model;
      return $.evolve({
        runFilter: nextFilter,
        selectedRunId: null,
        runDetail: null,
        runsError: null,
      }).run(LoadRuns.make({ automationId: nextFilter }));
    },
    UpdatedField: ($, { field, value }) =>
      $.evolve({
        form: (form) => changeField(form, field, value),
        envError: null,
        submitError: null,
        notice: null,
      }),
    UpdatedEnvKey: ($, { id, value }) =>
      $.evolve({
        envRows: (rows) => rows.map((row) => (row.id === id ? { ...row, key: value } : row)),
        envError: null,
        submitError: null,
      }),
    UpdatedEnvValue: ($, { id, value }) =>
      $.evolve({
        envRows: (rows) => rows.map((row) => (row.id === id ? { ...row, value } : row)),
        envError: null,
        submitError: null,
      }),
    ClickedAddEnvRow: ($) =>
      $.evolve({
        envRows: [...$.model.envRows, { id: `env-${$.model.nextEnvRowId}`, key: "", value: "" }],
        nextEnvRowId: $.model.nextEnvRowId + 1,
        envError: null,
      }),
    ClickedRemoveEnvRow: ($, { id }) =>
      $.evolve({
        envRows: $.model.envRows.filter((row) => row.id !== id),
        envError: null,
      }),
    SubmittedAutomationForm: ($) => {
      const form = AutomationValidation.submit($.model.form);
      const validated = AutomationValidation.validate(form);
      const envCheck = validateEnvRows($.model.envRows);
      const values = validated.value;
      if (values._tag === "None" || envCheck.error !== null) {
        return $.evolve({ form, envError: envCheck.error, submitError: null });
      }
      const autoDir = values.value.autoDir.trim();
      const input: AutomationInput = {
        name: values.value.name.trim(),
        repo: values.value.repo.trim(),
        ...(autoDir === "" ? {} : { autoDir }),
        env: envCheck.rows,
      };
      return $.evolve({ form, envError: null, submitError: null }).run(
        CreateAutomation.make({ input }),
      );
    },
    SucceededCreateAutomation: ($, { automation }) =>
      $.evolve({
        automations: $.model.automations.some((existing) => existing.id === automation.id)
          ? $.model.automations
          : [...$.model.automations, automation],
        form: emptyForm(),
        envRows: [],
        nextEnvRowId: 0,
        envError: null,
        submitError: null,
        automationsError: null,
        notice: `Created automation “${automation.name}”.`,
      }).run(LoadAutomations.make()),
    FailedCreateAutomation: ($, { reason }) => $.evolve({ submitError: reason }),
    ClickedDeleteAutomation: ($, { id }) =>
      $.evolve({ automationsError: null, notice: null }).run(DeleteAutomation.make({ id })),
    SucceededDeleteAutomation: ($, { id }) => {
      const nextFilter = $.model.runFilter === id ? null : $.model.runFilter;
      return $.evolve({
        automations: $.model.automations.filter((automation) => automation.id !== id),
        runFilter: nextFilter,
        selectedRunId: null,
        runDetail: null,
        automationsError: null,
        notice: "Automation deleted.",
      }).run(LoadAutomations.make(), LoadRuns.make({ automationId: nextFilter }));
    },
    FailedDeleteAutomation: ($, { reason }) => $.evolve({ automationsError: reason }),
    ClickedTriggerRun: ($, { automationId }) =>
      $.evolve({ automationsError: null, notice: null }).run(TriggerRun.make({ automationId })),
    SucceededTriggerRun: ($, { run }) =>
      $.evolve({
        selectedRunId: run.id,
        runDetail: run,
        runsError: null,
        notice: `Run finished: ${run.status}.`,
      }).run(LoadRuns.make({ automationId: $.model.runFilter })),
    FailedTriggerRun: ($, { reason }) => $.evolve({ automationsError: reason }),
    ClickedRun: ($, { id }) =>
      $.evolve({ selectedRunId: id, runDetail: null, runsError: null }).run(LoadRun.make({ id })),
    SucceededLoadRun: ($, { run }) =>
      $.model.selectedRunId === run.id ? $.evolve({ runDetail: run, runsError: null }) : $.model,
    FailedLoadRun: ($, { reason }) => $.evolve({ runsError: reason }),
  },
  head: () => [Head.title("auto")],
  view: appView,
});

/** The root with its Commands provided. The entry provides `ApiClient`. */
export const App = AppNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      LoadAutomations.layer,
      LoadRuns.layer,
      CreateAutomation.layer,
      DeleteAutomation.layer,
      TriggerRun.layer,
      LoadRun.layer,
    ),
  ),
);
