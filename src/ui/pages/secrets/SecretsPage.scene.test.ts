import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { ToastProvider } from "@/components/ui/sonner";
import { AutoClientError } from "../../../client/AutoClient.ts";
import { SecretId } from "../../../domain/Ids.ts";
import { testAutomation, testSecret } from "../../../domain/testing.ts";
import { DeleteSecret } from "./commands.ts";
import { NewSecretForm, NewSecretFormEvents } from "./NewSecretForm.ts";
import { SecretEditor, SecretEditorEvents } from "./SecretEditor.ts";
import { SecretsMessage } from "./SecretsModel.ts";
import { SecretsPageNoDeps, secretToast } from "./SecretsPage.ts";

const automation = testAutomation();
const used = testSecret({
  id: "sec_00000000000000000000000001",
  name: "GH_TOKEN",
  description: "GitHub",
  lastUsedAt: "2026-01-02T03:04:05.000Z",
  usedBy: [automation.id],
});
const unused = testSecret({ id: "sec_00000000000000000000000002", name: "SPARE" });

const loadedScene = HtmlScene.make(SecretsPageNoDeps, {}).pipe(
  Effect.map((s) => s.loaded("secrets", [used, unused]).loaded("automations", [automation])),
);

describe("secretToast", () => {
  it("is a success toast, one per secret", () => {
    expect(secretToast(used.id, "Rotated GH_TOKEN").toast).toEqual({
      id: `secret-${used.id}`,
      title: "Rotated GH_TOKEN",
      type: "success",
    });
  });
});

describe("SecretsPage", () => {
  it.effect("shows that the secrets are loading, then why they could not be read", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SecretsPageNoDeps, {});
      s.expect(Locator.text("Loading secrets…"))
        .toExist()
        .keepPending("automations")
        .loadFailed(
          "secrets",
          new AutoClientError({ message: "server down", status: 503, code: "Unavailable" }),
        )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("server down");
    }),
  );

  it.effect("lists each secret with what uses it and when it was last used, never a value", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene;
      s.expect(Locator.text("Nightly build"))
        .toExist()
        .expect(Locator.text("2026-01-02 03:04:05 UTC"))
        .toExist()
        .expect(HtmlLocator.role("link", { name: "Nightly build" }))
        .toHaveAttribute("href", `/automations/${automation.id}`)
        .expect(Locator.text("No automation"))
        .toExist()
        .expect(Locator.text("never"))
        .toExist();
    }),
  );

  it.effect("says when there are no secrets yet", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SecretsPageNoDeps, {});
      s.loaded("secrets", [])
        .loaded("automations", [])
        .expect(Locator.text("No secrets yet"))
        .toExist()
        .expect(HtmlLocator.role("heading", { name: "Secrets", level: 1 }))
        .toExist();
    }),
  );

  it.effect("tells what the create form created", () =>
    Effect.gen(function* () {
      const created = testSecret({ id: "sec_00000000000000000000000003", name: "NEW_TOKEN" });
      const s = yield* loadedScene;
      s.childEmit(NewSecretForm, NewSecretFormEvents.Created({ secret: created })).sent(
        ToastProvider,
        secretToast(created.id, "Created secret NEW_TOKEN"),
      );
    }),
  );

  it.effect("opens a secret's editor for a new value or description, and tells what it saved", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene;
      s.click(HtmlLocator.role("button", { name: "Rotate GH_TOKEN" }))
        .childEmit(SecretEditor, `${used.id}-rotate`, SecretEditorEvents.Saved({ secret: used }))
        .sent(ToastProvider, secretToast(used.id, "Rotated GH_TOKEN"))
        .click(HtmlLocator.role("button", { name: "Edit description of SPARE" }))
        .childEmit(SecretEditor, `${unused.id}-describe`, SecretEditorEvents.RequestedClose())
        .click(HtmlLocator.role("button", { name: "Edit description of SPARE" }))
        .childEmit(
          SecretEditor,
          `${unused.id}-describe`,
          SecretEditorEvents.Saved({ secret: { ...unused, description: "kept for later" } }),
        )
        .sent(ToastProvider, secretToast(unused.id, "Updated the description of SPARE"));
    }),
  );

  it.effect("deletes an unused secret once confirmed, and names the automations using one", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene;
      s.click(HtmlLocator.role("button", { name: "Delete GH_TOKEN" }))
        .expectNone()
        .click(HtmlLocator.role("button", { name: "Keep GH_TOKEN" }))
        .expect(HtmlLocator.role("button", { name: "Confirm delete GH_TOKEN" }))
        .toBeAbsent()
        .click(HtmlLocator.role("button", { name: "Delete GH_TOKEN" }))
        .click(HtmlLocator.role("button", { name: "Confirm delete GH_TOKEN" }))
        .expectExact(DeleteSecret.make({ id: SecretId.make(used.id), name: "GH_TOKEN" }))
        .resolve(
          DeleteSecret,
          SecretsMessage.FailedDeleteSecret({
            id: used.id,
            reason: `secret is used by ${automation.id}`,
            inUse: true,
          }),
        )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("GH_TOKEN is used by Nightly build: remove it from them first.")
        .click(HtmlLocator.role("button", { name: "Delete SPARE" }))
        .click(HtmlLocator.role("button", { name: "Confirm delete SPARE" }))
        .resolve(DeleteSecret, SecretsMessage.SucceededDeleteSecret({ name: "SPARE" }))
        .sent(ToastProvider, secretToast("SPARE", "Deleted SPARE"))
        .loaded("secrets", [used])
        .expect(HtmlLocator.role("heading", { name: "SPARE" }))
        .toBeAbsent();
    }),
  );
});
