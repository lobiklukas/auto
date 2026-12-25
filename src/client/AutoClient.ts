/**
 * The typed client of the `auto` API, shared by the UI and the CLI. It runs
 * over `effect/http` `HttpClient`; request bodies are encoded and responses
 * decoded with the domain Schemas. Every failure is an `AutoClientError`
 * carrying the API's `{ error, code }` and the HTTP status when the server
 * answered with an error status.
 */
import { Context, Duration, Effect, flow, Layer, Redacted, Schema, SchemaIssue } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { Automation, AutomationInput, AutomationPatch } from "../domain/Automation.ts";
import { Delivery, type DeliveryStatus, HookResponse, ManualRunInput } from "../domain/Delivery.ts";
import type {
  AutomationId,
  DeliveryId,
  InvitationId,
  RunId,
  SecretId,
  UserId,
} from "../domain/Ids.ts";
import { Notification } from "../domain/Notification.ts";
import { Run, RunLogPage, type RunStatus } from "../domain/Run.ts";
import { Secret, SecretInput, SecretUpdate } from "../domain/Secret.ts";
import { SessionLogin } from "../domain/Session.ts";
import { MAX_SPAN_PAGE_LIMIT, type RunSpan, RunSpanPage } from "../domain/Span.ts";
import {
  CreatedInvitation,
  EmailAddress,
  Invitation,
  InvitationInput,
  Member,
  MemberUpdate,
  type Role,
  SignInMethods,
  SocialProvider,
  Viewer,
} from "../domain/Team.ts";
import { apiPaths, type ListQueryParams } from "../routes.ts";

export class AutoClientError extends Schema.TaggedError<AutoClientError>()("AutoClientError", {
  message: Schema.String,
  /** The error status the server answered; null when it was not reached or answered 2xx. */
  status: Schema.NullOr(Schema.Int),
  /**
   * The `code` of the server's error body (its error tag), or the client's
   * own: `InvalidRequest` (a body its schema does not encode), `Unreachable`,
   * `UnexpectedResponse` (a body that does not decode), `Timeout`.
   */
  code: Schema.String,
}) {}

/** The server was not reached, did not answer in time, or answered 5xx: asking again may work. */
export const isTransient = (error: AutoClientError): boolean =>
  error.status === null
    ? error.code === "Unreachable" || error.code === "Timeout"
    : error.status >= 500;

/** The longest one API call may take. */
export const REQUEST_TIMEOUT = Duration.seconds(15);

const formatIssue = SchemaIssue.makeFormatterDefault();
const ErrorBody = Schema.Struct({ error: Schema.String, code: Schema.String });
const OkResponse = Schema.Struct({ ok: Schema.Boolean });
const AutomationList = Schema.Array(Automation);
const SecretList = Schema.Array(Secret);
const RunList = Schema.Array(Run);
const DeliveryList = Schema.Array(Delivery);
const NotificationList = Schema.Array(Notification);
const MemberList = Schema.Array(Member);
const InvitationList = Schema.Array(Invitation);

/** Better Auth's bodies for the two sign-ins; it redirects back to `callbackURL`, or with `?error=`. */
const SocialSignIn = Schema.Struct({
  provider: SocialProvider,
  callbackURL: Schema.String,
  errorCallbackURL: Schema.String,
  disableRedirect: Schema.Boolean,
});
const SocialSignInResponse = Schema.Struct({ url: Schema.String });
const EmailSignIn = Schema.Struct({
  email: EmailAddress,
  callbackURL: Schema.String,
  errorCallbackURL: Schema.String,
});
const EmailSignInResponse = Schema.Struct({ status: Schema.Boolean });
/** Where a refused sign-in lands: the overview's route takes `?error=`. */
const SIGN_IN_ERROR_PATH = "/";

/** The list filters with the automation's id and the status typed. */
export type ListQuery<Status> = ListQueryParams & {
  readonly automationId?: AutomationId | undefined;
  readonly status?: Status | undefined;
};

/** The filters of `listNotifications`. */
export type NotificationQuery = {
  readonly automationId?: AutomationId | undefined;
  readonly runId?: RunId | undefined;
  readonly limit?: number | undefined;
};

/** What `trigger` posts to a hook: the body is sent byte for byte, so a signature over it stays valid. */
export type HookPayload = {
  readonly body: string;
  readonly headers?: Readonly<Record<string, string>>;
};

export interface AutoClientService {
  /** Exchanges the admin token for the HttpOnly session cookie (`POST /api/session`). */
  readonly login: (token: Redacted.Redacted<string>) => Effect.Effect<void, AutoClientError>;
  /** The ways to sign in as a user; none when the server has only the admin token. */
  readonly signInMethods: () => Effect.Effect<SignInMethods, AutoClientError>;
  /** The provider's page to send the browser to; it comes back to `returnTo` (a path) signed in. */
  readonly signInWith: (
    provider: SocialProvider,
    returnTo: string,
  ) => Effect.Effect<string, AutoClientError>;
  /** Emails a sign-in link that opens `returnTo`, if the address is a member's or an invited one. */
  readonly emailSignInLink: (
    email: EmailAddress,
    returnTo: string,
  ) => Effect.Effect<void, AutoClientError>;
  /** Who this client is to the server. */
  readonly viewer: () => Effect.Effect<Viewer, AutoClientError>;
  readonly listMembers: () => Effect.Effect<ReadonlyArray<Member>, AutoClientError>;
  readonly setMemberRole: (id: UserId, role: Role) => Effect.Effect<Member, AutoClientError>;
  /** Ends their sessions too. */
  readonly removeMember: (id: UserId) => Effect.Effect<void, AutoClientError>;
  readonly listInvitations: () => Effect.Effect<ReadonlyArray<Invitation>, AutoClientError>;
  /** Invites the address, replacing an invitation it already has, and emails it. */
  readonly invite: (input: InvitationInput) => Effect.Effect<CreatedInvitation, AutoClientError>;
  readonly revokeInvitation: (id: InvitationId) => Effect.Effect<void, AutoClientError>;
  /** Ends the user's session and expires the admin token's cookie. */
  readonly logout: () => Effect.Effect<void, AutoClientError>;
  readonly listAutomations: () => Effect.Effect<ReadonlyArray<Automation>, AutoClientError>;
  readonly getAutomation: (id: AutomationId) => Effect.Effect<Automation, AutoClientError>;
  readonly createAutomation: (input: AutomationInput) => Effect.Effect<Automation, AutoClientError>;
  readonly updateAutomation: (
    id: AutomationId,
    patch: AutomationPatch,
  ) => Effect.Effect<Automation, AutoClientError>;
  /** Queues a run with this event, past the trigger: the `manual` delivery and its run (null when ignored). */
  readonly runAutomation: (
    id: AutomationId,
    input: ManualRunInput,
  ) => Effect.Effect<HookResponse, AutoClientError>;
  /** Its queued runs are cancelled. */
  readonly deleteAutomation: (
    id: AutomationId,
  ) => Effect.Effect<{ readonly ok: boolean }, AutoClientError>;
  readonly listSecrets: () => Effect.Effect<ReadonlyArray<Secret>, AutoClientError>;
  readonly createSecret: (input: SecretInput) => Effect.Effect<Secret, AutoClientError>;
  readonly updateSecret: (
    id: SecretId,
    update: SecretUpdate,
  ) => Effect.Effect<Secret, AutoClientError>;
  readonly deleteSecret: (id: SecretId) => Effect.Effect<{ readonly ok: boolean }, AutoClientError>;
  readonly listRuns: (
    query?: ListQuery<RunStatus>,
  ) => Effect.Effect<ReadonlyArray<Run>, AutoClientError>;
  readonly getRun: (id: RunId) => Effect.Effect<Run, AutoClientError>;
  /** Log chunks with `seq > after`. */
  readonly getRunLogs: (id: RunId, after: number) => Effect.Effect<RunLogPage, AutoClientError>;
  /** Up to a full page of spans with `seq > after`; `allRunSpans` reads every page. */
  readonly getRunSpans: (id: RunId, after: number) => Effect.Effect<RunSpanPage, AutoClientError>;
  readonly cancelRun: (id: RunId) => Effect.Effect<Run, AutoClientError>;
  /** A new run with the same event. */
  readonly retryRun: (id: RunId) => Effect.Effect<Run, AutoClientError>;
  readonly listDeliveries: (
    query?: ListQuery<DeliveryStatus>,
  ) => Effect.Effect<ReadonlyArray<Delivery>, AutoClientError>;
  readonly getDelivery: (id: DeliveryId) => Effect.Effect<Delivery, AutoClientError>;
  /** A new delivery evaluated from the stored body, without the trigger's verification. */
  readonly replayDelivery: (id: DeliveryId) => Effect.Effect<Delivery, AutoClientError>;
  readonly listNotifications: (
    query?: NotificationQuery,
  ) => Effect.Effect<ReadonlyArray<Notification>, AutoClientError>;
  /** Fires the hook: the delivery it recorded and the run it queued, if any. */
  readonly trigger: (
    automationId: AutomationId,
    payload: HookPayload,
  ) => Effect.Effect<HookResponse, AutoClientError>;
}

/** Every span recorded so far with `seq > after`, page by page; `done` when no more will come. */
export const allRunSpans = Effect.fn("allRunSpans")(function* (
  client: Pick<AutoClientService, "getRunSpans">,
  id: RunId,
  after: number,
) {
  const spans: Array<RunSpan> = [];
  let cursor = after;
  while (true) {
    const page = yield* client.getRunSpans(id, cursor);
    spans.push(...page.spans);
    const reached = page.spans.at(-1)?.seq;
    if (reached === undefined || reached >= page.lastSeq) return { spans, done: page.done };
    cursor = reached;
  }
});

export type AutoClientOptions = {
  /** Prepended to every path; "" keeps them relative (the page's origin in a browser). */
  readonly baseUrl: string;
  /** Sent as `Authorization: Bearer`. */
  readonly token?: Redacted.Redacted<string> | undefined;
};

/** Fails with the API's `{ error, code }` for an error status; with the error's own message otherwise. */
const failWithAutoClientError = (
  error: HttpClientError.HttpClientError | HttpBody.HttpBodyError | Schema.SchemaError,
): Effect.Effect<never, AutoClientError> => {
  switch (error._tag) {
    case "SchemaError":
      return Effect.fail(
        new AutoClientError({
          message: `unexpected response: ${error.message}`,
          status: null,
          code: "UnexpectedResponse",
        }),
      );
    case "HttpBodyError":
      return Effect.fail(
        new AutoClientError({
          message:
            error.reason._tag === "SchemaError"
              ? `invalid request: ${formatIssue(error.reason.issue)}`
              : "the request is not JSON",
          status: null,
          code: "InvalidRequest",
        }),
      );
    case "HttpClientError": {
      const reason = error.reason;
      if (reason._tag !== "StatusCodeError") {
        return Effect.fail(
          new AutoClientError({ message: error.message, status: null, code: "Unreachable" }),
        );
      }
      const status = reason.response.status;
      return HttpClientResponse.schemaBodyJson(ErrorBody)(reason.response).pipe(
        Effect.matchEffect({
          onFailure: () =>
            Effect.fail(
              new AutoClientError({
                message: `request failed with status ${status}`,
                status,
                code: "UnexpectedResponse",
              }),
            ),
          onSuccess: (body) =>
            Effect.fail(new AutoClientError({ message: body.error, status, code: body.code })),
        }),
      );
    }
  }
};

/** `url` without a trailing slash, as paths are appended to it. */
export const normalizeBaseUrl = (url: string): string => url.replace(/\/$/, "");

/** The client over the `HttpClient` in context. */
export const makeAutoClient = (options: AutoClientOptions) =>
  Effect.gen(function* () {
    const { token } = options;
    const http = (yield* HttpClient.HttpClient).pipe(
      HttpClient.mapRequest(
        flow(
          HttpClientRequest.prependUrl(normalizeBaseUrl(options.baseUrl)),
          HttpClientRequest.acceptJson,
          token === undefined ? (request) => request : HttpClientRequest.bearerToken(token),
        ),
      ),
      HttpClient.filterStatusOk,
    );

    /**
     * Sends the request and decodes its 2xx JSON body with `schema`, within
     * `REQUEST_TIMEOUT` (body read included), so a stalled server never hangs a caller.
     */
    const sendEncoded = <A>(
      request: Effect.Effect<HttpClientRequest.HttpClientRequest, HttpBody.HttpBodyError>,
      schema: Schema.ConstraintDecoder<A>,
    ): Effect.Effect<A, AutoClientError> =>
      request.pipe(
        Effect.flatMap(http.execute),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
        Effect.catch(failWithAutoClientError),
        Effect.timeoutOrElse({
          duration: REQUEST_TIMEOUT,
          orElse: () =>
            Effect.fail(
              new AutoClientError({
                message: `no response within ${Duration.format(REQUEST_TIMEOUT)}`,
                status: null,
                code: "Timeout",
              }),
            ),
        }),
      );

    const send = <A>(
      request: HttpClientRequest.HttpClientRequest,
      schema: Schema.ConstraintDecoder<A>,
    ) => sendEncoded(Effect.succeed(request), schema);

    /** `send` with `body` encoded by `bodySchema`; a body it does not encode is never sent. */
    const sendBody = <S extends Schema.ConstraintCodec<unknown, unknown, never, never>, A>(
      request: HttpClientRequest.HttpClientRequest,
      bodySchema: S,
      body: S["Type"],
      schema: Schema.ConstraintDecoder<A>,
    ) => sendEncoded(HttpClientRequest.schemaBodyJson(bodySchema)(request, body), schema);

    return AutoClient.of({
      login: Effect.fn("AutoClient.login")((adminToken) =>
        sendBody(
          HttpClientRequest.post(apiPaths.session()),
          SessionLogin,
          { token: adminToken },
          OkResponse,
        ).pipe(Effect.asVoid),
      ),
      logout: Effect.fn("AutoClient.logout")(() =>
        send(HttpClientRequest.delete(apiPaths.session()), OkResponse).pipe(Effect.asVoid),
      ),
      signInMethods: Effect.fn("AutoClient.signInMethods")(() =>
        send(HttpClientRequest.get(apiPaths.signIn()), SignInMethods),
      ),
      signInWith: Effect.fn("AutoClient.signInWith")((provider, returnTo) =>
        sendBody(
          HttpClientRequest.post(apiPaths.authSocial()),
          SocialSignIn,
          {
            provider,
            callbackURL: returnTo,
            errorCallbackURL: SIGN_IN_ERROR_PATH,
            disableRedirect: true,
          },
          SocialSignInResponse,
        ).pipe(Effect.map(({ url }) => url)),
      ),
      emailSignInLink: Effect.fn("AutoClient.emailSignInLink")((email, returnTo) =>
        sendBody(
          HttpClientRequest.post(apiPaths.authMagicLink()),
          EmailSignIn,
          { email, callbackURL: returnTo, errorCallbackURL: SIGN_IN_ERROR_PATH },
          EmailSignInResponse,
        ).pipe(Effect.asVoid),
      ),
      viewer: Effect.fn("AutoClient.viewer")(() =>
        send(HttpClientRequest.get(apiPaths.session()), Viewer),
      ),
      listMembers: Effect.fn("AutoClient.listMembers")(() =>
        send(HttpClientRequest.get(apiPaths.members()), MemberList),
      ),
      setMemberRole: Effect.fn("AutoClient.setMemberRole")((id, role) =>
        sendBody(HttpClientRequest.patch(apiPaths.member(id)), MemberUpdate, { role }, Member),
      ),
      removeMember: Effect.fn("AutoClient.removeMember")((id) =>
        send(HttpClientRequest.delete(apiPaths.member(id)), OkResponse).pipe(Effect.asVoid),
      ),
      listInvitations: Effect.fn("AutoClient.listInvitations")(() =>
        send(HttpClientRequest.get(apiPaths.invitations()), InvitationList),
      ),
      invite: Effect.fn("AutoClient.invite")((input) =>
        sendBody(
          HttpClientRequest.post(apiPaths.invitations()),
          InvitationInput,
          input,
          CreatedInvitation,
        ),
      ),
      revokeInvitation: Effect.fn("AutoClient.revokeInvitation")((id) =>
        send(HttpClientRequest.delete(apiPaths.invitation(id)), OkResponse).pipe(Effect.asVoid),
      ),
      listAutomations: Effect.fn("AutoClient.listAutomations")(() =>
        send(HttpClientRequest.get(apiPaths.automations()), AutomationList),
      ),
      getAutomation: Effect.fn("AutoClient.getAutomation")((id) =>
        send(HttpClientRequest.get(apiPaths.automation(id)), Automation),
      ),
      createAutomation: Effect.fn("AutoClient.createAutomation")((input) =>
        sendBody(
          HttpClientRequest.post(apiPaths.automations()),
          AutomationInput,
          input,
          Automation,
        ),
      ),
      updateAutomation: Effect.fn("AutoClient.updateAutomation")((id, patch) =>
        sendBody(
          HttpClientRequest.patch(apiPaths.automation(id)),
          AutomationPatch,
          patch,
          Automation,
        ),
      ),
      runAutomation: Effect.fn("AutoClient.runAutomation")((id, input) =>
        sendBody(
          HttpClientRequest.post(apiPaths.automationRuns(id)),
          ManualRunInput,
          input,
          HookResponse,
        ),
      ),
      deleteAutomation: Effect.fn("AutoClient.deleteAutomation")((id) =>
        send(HttpClientRequest.delete(apiPaths.automation(id)), OkResponse),
      ),
      listSecrets: Effect.fn("AutoClient.listSecrets")(() =>
        send(HttpClientRequest.get(apiPaths.secrets()), SecretList),
      ),
      createSecret: Effect.fn("AutoClient.createSecret")((input) =>
        sendBody(HttpClientRequest.post(apiPaths.secrets()), SecretInput, input, Secret),
      ),
      updateSecret: Effect.fn("AutoClient.updateSecret")((id, update) =>
        sendBody(HttpClientRequest.patch(apiPaths.secret(id)), SecretUpdate, update, Secret),
      ),
      deleteSecret: Effect.fn("AutoClient.deleteSecret")((id) =>
        send(HttpClientRequest.delete(apiPaths.secret(id)), OkResponse),
      ),
      listRuns: Effect.fn("AutoClient.listRuns")((query = {}) =>
        send(HttpClientRequest.get(apiPaths.runs(query)), RunList),
      ),
      getRun: Effect.fn("AutoClient.getRun")((id) =>
        send(HttpClientRequest.get(apiPaths.run(id)), Run),
      ),
      getRunLogs: Effect.fn("AutoClient.getRunLogs")((id, after) =>
        send(HttpClientRequest.get(apiPaths.runLogs(id, { after })), RunLogPage),
      ),
      getRunSpans: Effect.fn("AutoClient.getRunSpans")((id, after) =>
        send(
          HttpClientRequest.get(apiPaths.runSpans(id, { after, limit: MAX_SPAN_PAGE_LIMIT })),
          RunSpanPage,
        ),
      ),
      cancelRun: Effect.fn("AutoClient.cancelRun")((id) =>
        send(HttpClientRequest.post(apiPaths.runCancel(id)), Run),
      ),
      retryRun: Effect.fn("AutoClient.retryRun")((id) =>
        send(HttpClientRequest.post(apiPaths.runRetry(id)), Run),
      ),
      listDeliveries: Effect.fn("AutoClient.listDeliveries")((query = {}) =>
        send(HttpClientRequest.get(apiPaths.deliveries(query)), DeliveryList),
      ),
      getDelivery: Effect.fn("AutoClient.getDelivery")((id) =>
        send(HttpClientRequest.get(apiPaths.delivery(id)), Delivery),
      ),
      replayDelivery: Effect.fn("AutoClient.replayDelivery")((id) =>
        send(HttpClientRequest.post(apiPaths.deliveryReplay(id)), Delivery),
      ),
      listNotifications: Effect.fn("AutoClient.listNotifications")((query = {}) =>
        send(HttpClientRequest.get(apiPaths.notifications(query)), NotificationList),
      ),
      trigger: Effect.fn("AutoClient.trigger")((automationId, payload) =>
        send(
          HttpClientRequest.post(apiPaths.hook(automationId)).pipe(
            HttpClientRequest.setHeaders(payload.headers ?? {}),
            HttpClientRequest.bodyText(payload.body, "application/json"),
          ),
          HookResponse,
        ),
      ),
    });
  });

export class AutoClient extends Context.Service<AutoClient, AutoClientService>()(
  "auto/client/AutoClient",
) {
  /** Over any `HttpClient`. */
  static readonly layerNoDeps = (
    options: AutoClientOptions,
  ): Layer.Layer<AutoClient, never, HttpClient.HttpClient> =>
    Layer.effect(AutoClient, makeAutoClient(options));

  /** Over the platform's `fetch`. */
  static readonly layer = (options: AutoClientOptions): Layer.Layer<AutoClient> =>
    AutoClient.layerNoDeps(options).pipe(Layer.provide(FetchHttpClient.layer));
}
