import { describe, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { testSecret } from "../../../domain/testing.ts";
import {
  CreateSecret,
  NewSecretFormEvents,
  NewSecretFormMessage,
  NewSecretFormNoDeps,
} from "./NewSecretForm.ts";

describe("NewSecretForm", () => {
  it.effect("creates a secret with a hidden value, after checking its name", () =>
    Effect.gen(function* () {
      const created = testSecret({ id: "sec_00000000000000000000000003", name: "NEW_TOKEN" });
      const s = yield* HtmlScene.make(NewSecretFormNoDeps, { framed: true });
      s.type(HtmlLocator.label("Name"), "lower")
        .click(HtmlLocator.role("button", { name: "Create secret" }))
        .expect(
          Locator.text("Use capital letters, digits and underscores, not starting with a digit"),
        )
        .toExist()
        .expect(Locator.text("Value is required"))
        .toExist()
        .expect(HtmlLocator.label("Value"))
        .toHaveAttributes({ "aria-invalid": "true", "aria-required": "true" })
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
        .resolve(CreateSecret, NewSecretFormMessage.SucceededCreateSecret({ secret: created }))
        .emitted(NewSecretFormEvents.Created({ secret: created }))
        .expect(HtmlLocator.label("Value"))
        .toHaveValue("");
    }),
  );

  it.effect("shows why the API refused it", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NewSecretFormNoDeps, { framed: true });
      s.type(HtmlLocator.label("Name"), "GH_TOKEN")
        .type(HtmlLocator.label("Value"), "s3cret")
        .click(HtmlLocator.role("button", { name: "Create secret" }))
        .resolve(
          CreateSecret,
          NewSecretFormMessage.FailedCreateSecret({ reason: "secret GH_TOKEN already exists" }),
        )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("secret GH_TOKEN already exists");
    }),
  );
});
