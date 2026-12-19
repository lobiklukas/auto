/**
 * Shown instead of the page asked for while the API refuses the session: the
 * admin token is exchanged for the session cookie, then the page comes back.
 */
import { Effect, Redacted, Schema } from "effect";
import { Command, Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { panelClass } from "@/components/layout";
import { fieldDescriptionId, fieldLabelClass, inputClass } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { AutoClient } from "../../client/AutoClient.ts";
import { AutomationsTag } from "../automations/ListAutomations.ts";
import { DeliveriesTag } from "../deliveries/ListDeliveries.ts";
import { RunsTag } from "../runs/ListRuns.ts";
import { SecretsTag } from "../secrets/ListSecrets.ts";
import { Session } from "../session/Session.ts";

const Token = Schema.Redacted(Schema.String);

export const LoginMessage = UiSchema.TaggedEnum({
  UpdatedToken: { token: Token },
  SubmittedLogin: {},
  SucceededLogin: {},
  FailedLogin: { reason: Schema.String },
});

/** Signs the session back in; what the pages read while it was out is read again. */
export class Login extends Command.Service<Login>()("auto/Login", {
  args: { token: Token },
  success: LoginMessage,
  invalidates: () => [AutomationsTag, SecretsTag, RunsTag, DeliveriesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      const session = yield* Session;
      return ({ token }) =>
        client.login(token).pipe(
          Effect.andThen(session.setSignedOut(false)),
          Effect.match({
            onSuccess: () => LoginMessage.SucceededLogin(),
            onFailure: (error) =>
              LoginMessage.FailedLogin({
                reason: error.status === 401 ? "That token is not the admin token." : error.message,
              }),
          }),
        );
    }),
  );
}

const TOKEN_INPUT = "login-token";

export const LoginPageNoDeps = Html.component({
  name: "LoginPage",
  model: Schema.Struct({ token: Token, error: Schema.NullOr(Schema.String) }),
  message: LoginMessage,
}).make({
  init: () => ({ token: Redacted.make(""), error: null }),
  update: {
    UpdatedToken: ($, { token }) => $.evolve({ token: () => token, error: null }),
    SubmittedLogin: ($) =>
      Redacted.value($.model.token).trim() === ""
        ? $.evolve({ error: "Enter the admin token." })
        : $.evolve({ error: null }).run(Login.make({ token: $.model.token })),
    SucceededLogin: ($) => $.evolve({ token: () => Redacted.make("") }),
    FailedLogin: ($, { reason }) => $.evolve({ error: reason }),
  },
  head: () => [Head.title("Log in")],
  view: (h, model) => {
    const busy = h.isRunning(Login);
    return h.form
      .attr("aria-label", "Log in")
      .attr("novalidate", "")
      .class(cn(panelClass, "mx-auto mt-[8vh] flex w-full max-w-sm flex-col gap-6 p-6 sm:p-8"))
      .on("submit", LoginMessage.SubmittedLogin())
      .children(
        h.div
          .class("flex flex-col gap-2")
          .children(
            h.h2.class("text-xl font-semibold tracking-[-0.02em]").children("Log in to auto"),
            h.p
              .class("text-[13px] text-pretty text-muted-foreground")
              .children(
                "The server asks for its admin token (",
                h.code.class("font-mono text-xs text-foreground").children("AUTO_ADMIN_TOKEN"),
                ").",
              ),
          ),
        h.div.class("flex flex-col gap-2").children(
          h.label.attr("for", TOKEN_INPUT).class(fieldLabelClass).children("Admin token"),
          h.input
            .id(TOKEN_INPUT)
            .class(cn(inputClass, "font-mono"))
            .attrs({
              type: "password",
              autocomplete: "current-password",
              spellcheck: "false",
              "aria-invalid": model.error === null ? undefined : "true",
              "aria-describedby":
                model.error === null ? undefined : fieldDescriptionId(TOKEN_INPUT),
            })
            .value(Redacted.value(model.token))
            .disabled(busy)
            .on("input", ({ value }) => LoginMessage.UpdatedToken({ token: Redacted.make(value) })),
          model.error !== null &&
            Alert(h).attr("id", fieldDescriptionId(TOKEN_INPUT)).children(model.error),
        ),
        Button(h, { props: { type: "submit", disabled: busy } })
          .class("w-full")
          .children(busy ? "Logging in…" : "Log in"),
      );
  },
});

export const LoginPage = LoginPageNoDeps.pipe(Component.provide(Login.layer));
