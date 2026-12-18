import { describe, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { SecretId } from "../../../domain/Ids.ts";
import { testAutomation, testSecret } from "../../../domain/testing.ts";
import {
  CreateSecret,
  DeleteSecret,
  LoadSecrets,
  LoadSecretUsers,
  UpdateSecret,
} from "./commands.ts";
import { SecretsMessage } from "./SecretsModel.ts";
import { SecretsPageNoDeps } from "./SecretsPage.ts";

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
  Effect.map((s) =>
    s
      .expectExact(LoadSecrets.make(), LoadSecretUsers.make())
      .resolve(LoadSecrets, SecretsMessage.SucceededLoadSecrets({ secrets: [used, unused] }))
      .resolve(
        LoadSecretUsers,
        SecretsMessage.SucceededLoadAutomations({ automations: [automation] }),
      ),
  ),
);

describe("SecretsPage", () => {
  it.effect("lists each secret with what uses it and when it was last used, never a value", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene;
      s.expect(Locator.text("Nightly build"))
        .toExist()
        .expect(Locator.text("2026-01-02 03:04:05 UTC"))
        .toExist()
        .expect(Locator.text("No automation"))
        .toExist()
        .expect(Locator.text("never"))
        .toExist();
    }),
  );

  it.effect("creates a secret with a hidden value, after checking its name", () =>
    Effect.gen(function* () {
      const created = testSecret({ id: "sec_00000000000000000000000003", name: "NEW_TOKEN" });
      const s = yield* loadedScene;
      s.type(HtmlLocator.label("Name"), "lower")
        .click(HtmlLocator.role("button", { name: "Create secret" }))
        .expect(
          Locator.text("Use capital letters, digits and underscores, not starting with a digit"),
        )
        .toExist()
        .expect(Locator.text("Value is required"))
        .toExist()
        .expectNone()
        .type(HtmlLocator.label("Name"), "NEW_TOKEN")
        .type(HtmlLocator.label("Value"), "s3cret")
        .expect(HtmlLocator.label("Value"))
        .toHaveAttribute("type", "password")
        .type(HtmlLocator.label("Description"), "for the docs")
        .click(HtmlLocator.role("button", { name: "Create secret" }))
        .expectExact(
          CreateSecret.make({
            input: {
              name: "NEW_TOKEN",
              value: Redacted.make("s3cret"),
              description: "for the docs",
            },
          }),
        )
        .resolve(CreateSecret, SecretsMessage.SucceededCreateSecret({ secret: created }))
        .expectExact(LoadSecrets.make())
        .resolve(
          LoadSecrets,
          SecretsMessage.SucceededLoadSecrets({ secrets: [used, unused, created] }),
        )
        .expect(HtmlLocator.role("status"))
        .toHaveText("Created secret NEW_TOKEN.")
        .expect(HtmlLocator.label("Value"))
        .toHaveValue("");
    }),
  );

  it.effect("rotates a value and edits a description", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene;
      s.click(HtmlLocator.role("button", { name: "Rotate GH_TOKEN" }))
        .click(HtmlLocator.role("button", { name: "Save value" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Enter the new value")
        .type(HtmlLocator.label("New value"), "rotated")
        .click(HtmlLocator.role("button", { name: "Save value" }))
        .expectExact(
          UpdateSecret.make({ id: used.id, update: { value: Redacted.make("rotated") } }),
        )
        .resolve(UpdateSecret, SecretsMessage.SucceededUpdateSecret({ secret: used }))
        .expect(HtmlLocator.role("status"))
        .toHaveText("Rotated GH_TOKEN.")
        .click(HtmlLocator.role("button", { name: "Edit description of SPARE" }))
        .type(HtmlLocator.label("New description"), "kept for later")
        .click(HtmlLocator.role("button", { name: "Save description" }))
        .expectExact(
          UpdateSecret.make({ id: unused.id, update: { description: "kept for later" } }),
        )
        .resolve(
          UpdateSecret,
          SecretsMessage.SucceededUpdateSecret({
            secret: { ...unused, description: "kept for later" },
          }),
        )
        .expect(Locator.text("kept for later"))
        .toExist();
    }),
  );

  it.effect("deletes an unused secret, and names the automations that still use one", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene;
      s.click(HtmlLocator.role("button", { name: "Delete GH_TOKEN" }))
        .expectExact(DeleteSecret.make({ id: SecretId.make(used.id) }))
        .resolve(
          DeleteSecret,
          SecretsMessage.FailedDeleteSecret({
            id: used.id,
            reason: `secret is used by ${automation.id}`,
            inUse: true,
          }),
        )
        .expectExact(LoadSecrets.make(), LoadSecretUsers.make())
        .resolve(LoadSecrets, SecretsMessage.SucceededLoadSecrets({ secrets: [used, unused] }))
        .resolve(
          LoadSecretUsers,
          SecretsMessage.SucceededLoadAutomations({ automations: [automation] }),
        )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("GH_TOKEN is used by Nightly build: remove it from them first.")
        .click(HtmlLocator.role("button", { name: "Delete SPARE" }))
        .resolve(DeleteSecret, SecretsMessage.SucceededDeleteSecret({ id: unused.id }))
        .expect(HtmlLocator.role("status"))
        .toHaveText("Deleted SPARE.")
        .expect(HtmlLocator.role("heading", { name: "SPARE" }))
        .toBeAbsent();
    }),
  );
});
