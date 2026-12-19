/**
 * Shown instead of the page asked for while the API refuses the session: the
 * admin token is exchanged for the session cookie, then the page comes back.
 */
import { Effect, Redacted, Schema } from "effect";
import { Command, Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { fieldDescriptionId } from "@/lib/fields";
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

/** The auto mark: a run button, white tile on black (as the shell's). */
const Mark = <M>(h: Html.H<M>) =>
  h.svg
    .attrs({ viewBox: "0 0 32 32", "aria-hidden": "true" })
    .class("size-8 shrink-0")
    .children(
      h.rect.attrs({ width: "32", height: "32", rx: "7", fill: "#ededed" }),
      h.path.attrs({
        d: "M12 9.8a1.2 1.2 0 0 1 1.8-1l9.2 6.2a1.2 1.2 0 0 1 0 2l-9.2 6.2a1.2 1.2 0 0 1-1.8-1z",
        fill: "#000",
      }),
      h.rect.attrs({ x: "7", y: "9", width: "2.4", height: "14", rx: "1.2", fill: "#000" }),
    );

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
    const invalid = model.error !== null;
    return Card(h, { class: "w-full max-w-sm gap-6 py-6" }).children(
      CardHeader(h, { class: "gap-2 px-6" }).children(
        h.div.class("pb-2").children(Mark(h)),
        CardTitle(h).children(
          h.h1.class("text-xl font-semibold tracking-[-0.02em]").children("Log in to auto"),
        ),
        CardDescription(h, { class: "text-[13px] text-pretty" }).children(
          "Enter the server's admin token (",
          h.code.class("font-mono text-xs text-foreground").children("AUTO_ADMIN_TOKEN"),
          ").",
        ),
      ),
      CardContent(h, { class: "px-6" }).children(
        h.form
          .attr("aria-label", "Log in")
          .attr("novalidate", "")
          .class("flex flex-col gap-5")
          .on("submit", LoginMessage.SubmittedLogin())
          .children(
            Field(h)
              .attr("data-invalid", invalid ? "true" : undefined)
              .children(
                FieldLabel(h).attr("for", TOKEN_INPUT).children("Admin token"),
                Input(h, {
                  props: { value: Redacted.value(model.token), disabled: busy },
                  onUpdate: ({ value }) =>
                    LoginMessage.UpdatedToken({ token: Redacted.make(value) }),
                  class: "font-mono",
                }).attrs({
                  id: TOKEN_INPUT,
                  type: "password",
                  autocomplete: "current-password",
                  spellcheck: "false",
                  "aria-invalid": invalid ? "true" : undefined,
                  "aria-describedby": invalid ? fieldDescriptionId(TOKEN_INPUT) : undefined,
                }),
                model.error !== null &&
                  FieldError(h, { class: "text-[13px]" })
                    .attr("id", fieldDescriptionId(TOKEN_INPUT))
                    .children(model.error),
              ),
            Button(h, { props: { type: "submit", disabled: busy } })
              .class("w-full")
              .children(busy ? "Logging in…" : "Log in"),
          ),
      ),
    );
  },
});

export const LoginPage = LoginPageNoDeps.pipe(Component.provide(Login.layer));
