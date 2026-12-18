import { describe, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { testSecret } from "../../../domain/testing.ts";
import {
  SecretEditorEvents,
  SecretEditorMessage,
  SecretEditorNoDeps,
  UpdateSecret,
} from "./SecretEditor.ts";

const secret = testSecret({ id: "sec_00000000000000000000000001", name: "GH_TOKEN" });

describe("SecretEditor", () => {
  it.effect("rotates a value once one is typed, with the problem on the input", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SecretEditorNoDeps, { secret, mode: "rotate" });
      s.click(HtmlLocator.role("button", { name: "Save value" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Enter the new value")
        .expect(HtmlLocator.label("New value"))
        .toHaveAttributes({
          type: "password",
          "aria-invalid": "true",
          "aria-describedby": `secret-edit-${secret.id}-description`,
        })
        .type(HtmlLocator.label("New value"), "rotated")
        .expect(HtmlLocator.label("New value"))
        .toHaveAttributes({ "aria-invalid": false })
        .click(HtmlLocator.role("button", { name: "Save value" }))
        .expectExact(
          UpdateSecret.make({ id: secret.id, update: { value: Redacted.make("rotated") } }),
        )
        .resolve(UpdateSecret, SecretEditorMessage.SucceededUpdateSecret({ secret }))
        .emitted(SecretEditorEvents.Saved({ secret }));
    }),
  );

  it.effect("edits the description from the current one, or asks to close", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SecretEditorNoDeps, { secret, mode: "describe" });
      s.expect(HtmlLocator.label("New description"))
        .toHaveValue(secret.description)
        .type(HtmlLocator.label("New description"), "kept for later")
        .click(HtmlLocator.role("button", { name: "Save description" }))
        .expectExact(
          UpdateSecret.make({ id: secret.id, update: { description: "kept for later" } }),
        )
        .resolve(UpdateSecret, SecretEditorMessage.FailedUpdateSecret({ reason: "server down" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("server down")
        .click(HtmlLocator.role("button", { name: "Cancel" }))
        .emitted(SecretEditorEvents.RequestedClose());
    }),
  );
});
