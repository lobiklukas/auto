/**
 * Shown instead of the page asked for while the API refuses the session: sign
 * in as a user with one of the server's methods, or trade the admin token for
 * the session cookie. Without user sign-in only the token is asked for.
 */
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, UiSchema, Validation } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ErrorAlert, Notice } from "@/components/feedback";
import { Loading } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Description, describedBy, errorOf, fieldDescriptionId } from "@/lib/fields";
import { AutoClient } from "../../client/AutoClient.ts";
import { EmailAddress, type SignInMethod, SocialProvider } from "../../domain/Team.ts";
import { AutomationsTag } from "../automations/ListAutomations.ts";
import { DeliveriesTag } from "../deliveries/ListDeliveries.ts";
import { RunsTag } from "../runs/ListRuns.ts";
import { SecretsTag } from "../secrets/ListSecrets.ts";
import { Session } from "../session/Session.ts";
import { GetSignInMethods, TeamTag } from "../team/queries.ts";

const Token = Schema.Redacted(Schema.String);

export const EmailValidation = Validation.make({
  email: {
    required: "Enter your email address.",
    rules: [Validation.Rule.fromSchema(EmailAddress, "Enter an email address.")],
  },
});

export const LoginMessage = UiSchema.TaggedEnum({
  UpdatedToken: { token: Token },
  SubmittedLogin: {},
  SucceededLogin: {},
  FailedLogin: { reason: Schema.String },
  ClickedUseToken: {},
  ClickedProvider: { provider: SocialProvider },
  /** The browser is on its way to the provider's page. */
  LeftForProvider: {},
  UpdatedEmail: { value: Schema.String },
  SubmittedEmail: {},
  SentLink: { email: Schema.String },
  FailedSignIn: { reason: Schema.String },
});

/** Signs the session back in; what the pages read while it was out is read again. */
export class Login extends Command.Service<Login>()("auto/Login", {
  args: { token: Token },
  success: LoginMessage,
  invalidates: () => [AutomationsTag, SecretsTag, RunsTag, DeliveriesTag, TeamTag],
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

/** The page to come back to; a refused sign-in's `?error=` is not part of it. */
const currentPage = Effect.sync(() => {
  const { pathname, search } = window.location;
  return pathname === "/" ? "/" : `${pathname}${search}`;
});

/** Sends the browser to the provider, which sends it back signed in. */
export class SignInWith extends Command.Service<SignInWith>()("auto/SignInWith", {
  args: { provider: SocialProvider },
  success: LoginMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ provider }) =>
        currentPage.pipe(
          Effect.flatMap((page) => client.signInWith(provider, page)),
          Effect.tap((url) => Effect.sync(() => window.location.assign(url))),
          Effect.match({
            onSuccess: () => LoginMessage.LeftForProvider(),
            onFailure: (error) => LoginMessage.FailedSignIn({ reason: error.message }),
          }),
        );
    }),
  );
}

export class EmailSignInLink extends Command.Service<EmailSignInLink>()("auto/EmailSignInLink", {
  args: { email: EmailAddress },
  success: LoginMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ email }) =>
        currentPage.pipe(
          Effect.flatMap((page) => client.emailSignInLink(email, page)),
          Effect.match({
            onSuccess: () => LoginMessage.SentLink({ email }),
            onFailure: (error) =>
              LoginMessage.FailedSignIn({
                reason:
                  error.status === 429
                    ? "Too many tries. Wait a minute, then try again."
                    : error.message,
              }),
          }),
        );
    }),
  );
}

/** Why the sign-in was refused, from the code it redirected back with. */
const refusal = (code: string): string => {
  switch (code) {
    case "not_invited":
      return "That address has no invitation. Ask an owner or admin of this server for one.";
    case "email_not_verified":
    case "account_not_linked":
      return "The provider has not verified your email address. Verify it there, then try again.";
    case "INVALID_TOKEN":
      return "That link has expired or was already used. Ask for a new one.";
    case "access_denied":
      return "Sign-in was cancelled.";
    default:
      return "Sign-in failed. Try again.";
  }
};

const PROVIDERS = [
  { provider: "google", label: "Google" },
  { provider: "github", label: "GitHub" },
] as const satisfies ReadonlyArray<{ provider: SocialProvider; label: string }>;

const TOKEN_INPUT = "login-token";
const EMAIL_INPUT = "login-email";

type H = Html.H<typeof LoginMessage.Type>;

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

const TokenField = Html.ref("LoginPage.token", "input");

/** Between one way to sign in and the next kind of one. */
const Or = (h: H) =>
  h.div
    .class(
      "flex items-center gap-3 text-sm text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border",
    )
    .children("or");

const TokenForm = (h: H, model: LoginModel) => {
  const busy = h.isRunning(Login);
  const invalid = model.error !== null;
  return h.form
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
            onUpdate: ({ value }) => LoginMessage.UpdatedToken({ token: Redacted.make(value) }),
            class: "font-mono",
          })
            .ref(TokenField)
            .attrs({
              id: TOKEN_INPUT,
              type: "password",
              autocomplete: "current-password",
              spellcheck: "false",
              "aria-invalid": invalid ? "true" : undefined,
              "aria-describedby": invalid ? fieldDescriptionId(TOKEN_INPUT) : undefined,
            }),
          model.error !== null &&
            FieldError(h, { class: "text-sm" })
              .attr("id", fieldDescriptionId(TOKEN_INPUT))
              .children(model.error),
        ),
      Button(h, { props: { type: "submit", disabled: busy } })
        .class("w-full")
        .children(busy ? "Logging in…" : "Log in"),
    );
};

const OtherWays = (h: H, model: LoginModel, methods: ReadonlyArray<SignInMethod>) => {
  const leaving = h.isRunning(SignInWith);
  const sending = h.isRunning(EmailSignInLink);
  const emailError = errorOf(EmailValidation.validate(model.email).fields.email);
  const providers = PROVIDERS.filter(({ provider }) => methods.includes(provider));
  return [
    ...providers.map(({ provider, label }) =>
      Button(h, {
        variant: "outline",
        class: "w-full",
        props: { type: "button", disabled: leaving },
        onPress: LoginMessage.ClickedProvider({ provider }),
      })
        .key(provider)
        .children(`Continue with ${label}`),
    ),
    providers.length > 0 && methods.includes("email") && Or(h).key("or-email"),
    methods.includes("email") &&
      (model.sentTo !== null
        ? Notice(h).children(
            `If ${model.sentTo} is in the team or invited, a sign-in link is on its way. It works once, for 10 minutes.`,
          )
        : h.form
            .attr("aria-label", "Sign in by email")
            .attr("novalidate", "")
            .class("flex flex-col gap-3")
            .on("submit", LoginMessage.SubmittedEmail())
            .children(
              Field(h, { class: "gap-2" }).children(
                FieldLabel(h).attr("for", EMAIL_INPUT).children("Email"),
                Input(h, {
                  props: { value: model.email.values.email, disabled: sending },
                  onUpdate: ({ value }) => LoginMessage.UpdatedEmail({ value }),
                }).attrs({
                  id: EMAIL_INPUT,
                  type: "email",
                  autocomplete: "email",
                  ...describedBy(EMAIL_INPUT, emailError),
                }),
                Description(h, EMAIL_INPUT, emailError, undefined),
              ),
              Button(h, {
                class: "w-full",
                props: { type: "submit", disabled: sending },
              }).children(sending ? "Sending…" : "Email me a sign-in link"),
            )),
  ];
};

const LoginModelSchema = Schema.Struct({
  token: Token,
  error: Schema.NullOr(Schema.String),
  /** The token's form is open next to the other ways. */
  usesToken: Schema.Boolean,
  email: EmailValidation.State,
  /** Where the last sign-in link went. */
  sentTo: Schema.NullOr(Schema.String),
  signInError: Schema.NullOr(Schema.String),
});
type LoginModel = typeof LoginModelSchema.Type;

export const LoginPageNoDeps = Html.component({
  name: "LoginPage",
  /** The code a refused sign-in came back with. */
  props: Schema.Struct({ error: Schema.NullOr(Schema.String) }),
  model: LoginModelSchema,
  message: LoginMessage,
  queries: { methods: { query: GetSignInMethods, args: () => ({}) } },
}).make({
  init: ($) => ({
    token: Redacted.make(""),
    error: null,
    usesToken: false,
    email: EmailValidation.init({ email: "" }),
    sentTo: null,
    signInError: $.props.error === null ? null : refusal($.props.error),
  }),
  update: {
    UpdatedToken: ($, { token }) => $.evolve({ token: () => token, error: null }),
    SubmittedLogin: ($) =>
      Redacted.value($.model.token).trim() === ""
        ? $.evolve({ error: "Enter the admin token." })
        : $.evolve({ error: null }).run(Login.make({ token: $.model.token })),
    SucceededLogin: ($) => $.evolve({ token: () => Redacted.make("") }),
    FailedLogin: ($, { reason }) => $.evolve({ error: reason }),
    ClickedUseToken: ($) =>
      $.evolve({ usesToken: true, signInError: null }).run(
        HtmlCommand.focus(TokenField, () => Component.noop),
      ),
    ClickedProvider: ($, { provider }) =>
      $.evolve({ signInError: null }).run(SignInWith.make({ provider })),
    LeftForProvider: ($) => $.model,
    UpdatedEmail: ($, { value }) =>
      $.evolve({ email: (form) => EmailValidation.change(form, "email", value) }),
    SubmittedEmail: ($) => {
      const form = EmailValidation.submit($.model.email);
      return Option.match(EmailValidation.validate(form).value, {
        onNone: () => $.evolve({ email: () => form }),
        onSome: ({ email }) =>
          $.evolve({ email: () => form, signInError: null }).run(
            EmailSignInLink.make({ email: email.trim().toLowerCase() }),
          ),
      });
    },
    SentLink: ($, { email }) => $.evolve({ sentTo: () => email }),
    FailedSignIn: ($, { reason }) => $.evolve({ signInError: reason }),
  },
  head: () => [Head.title("Log in")],
  view: (h, model) => {
    const loading = AsyncResult.isInitial(h.queries.methods);
    // A server that does not say how to sign in still takes the token.
    const methods = AsyncResult.getOrElse(h.queries.methods, () => ({ methods: [] })).methods;
    const asksToken = methods.length === 0 || model.usesToken;
    return Card(h, { class: "w-full max-w-sm gap-6 py-6" }).children(
      CardHeader(h, { class: "gap-2 px-6" }).children(
        h.div.class("pb-2").children(Mark(h)),
        CardTitle(h).children(
          h.h1.class("text-xl font-semibold tracking-[-0.02em]").children("Log in to auto"),
        ),
        !loading &&
          CardDescription(h, { class: "text-sm text-pretty" }).children(
            ...(methods.length === 0
              ? [
                  "Enter the server's admin token (",
                  h.code.class("font-mono text-xs text-foreground").children("AUTO_ADMIN_TOKEN"),
                  ").",
                ]
              : ["Use the email address you were invited with."]),
          ),
      ),
      CardContent(h, { class: "flex flex-col gap-4 px-6" }).children(
        model.signInError !== null && ErrorAlert(h).children(model.signInError),
        ...(loading ? [Loading(h, "Loading…")] : OtherWays(h, model, methods)),
        !loading && asksToken && methods.length > 0 && Or(h).key("or-token"),
        !loading && asksToken && TokenForm(h, model),
        !loading &&
          !asksToken &&
          Button(h, {
            variant: "ghost",
            size: "sm",
            class: "text-muted-foreground",
            props: { type: "button" },
            onPress: LoginMessage.ClickedUseToken(),
          }).children("Use the admin token"),
      ),
    );
  },
});

export const LoginPage = LoginPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(Login.layer, SignInWith.layer, EmailSignInLink.layer, GetSignInMethods.layer),
  ),
);
