/** The invite form: an address and the role it gets. */
import { Effect, Option, Schema } from "effect";
import { Command, Component, UiSchema, Validation } from "effect/ui";
import { Html } from "effect/ui/html";
import { ErrorAlert } from "@/components/feedback";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Description, describedBy, errorOf } from "@/lib/fields";
import { AutoClient } from "../../../client/AutoClient.ts";
import {
  CreatedInvitation,
  EmailAddress,
  InvitationInput,
  mayManage,
  Role,
} from "../../../domain/Team.ts";
import { TeamTag } from "../../team/queries.ts";

export const ROLE_HINT: Record<Role, string> = {
  member: "Uses everything, but does not manage the team.",
  admin: "Also invites, removes and changes members and admins.",
  owner: "Also manages the owners.",
};

export const InviteValidation = Validation.make({
  email: {
    required: "Email is required",
    rules: [Validation.Rule.fromSchema(EmailAddress, "Enter an email address")],
  },
});

export const InviteFormMessage = UiSchema.TaggedEnum({
  UpdatedEmail: { value: Schema.String },
  PickedRole: { role: Role },
  SubmittedInvite: {},
  SucceededInvite: { created: CreatedInvitation },
  FailedInvite: { reason: Schema.String },
});

export const InviteFormEvents = UiSchema.TaggedEnum({ Invited: { created: CreatedInvitation } });

export class Invite extends Command.Service<Invite>()("auto/team/Invite", {
  args: { input: InvitationInput },
  success: InviteFormMessage,
  invalidates: () => [TeamTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* AutoClient;
      return ({ input }) =>
        client.invite(input).pipe(
          Effect.match({
            onSuccess: (created) => InviteFormMessage.SucceededInvite({ created }),
            onFailure: (error) => InviteFormMessage.FailedInvite({ reason: error.message }),
          }),
        );
    }),
  );
}

const emptyForm = () => InviteValidation.init({ email: "" });

/** The form as defined, requiring its Command. Tests resolve it by hand. */
export const InviteFormNoDeps = Html.component({
  name: "InviteForm",
  props: Schema.Struct({ viewerRole: Role }),
  model: Schema.Struct({
    form: InviteValidation.State,
    role: Role,
    error: Schema.NullOr(Schema.String),
  }),
  message: InviteFormMessage,
  events: InviteFormEvents,
}).make({
  init: () => ({ form: emptyForm(), role: "member" as const, error: null }),
  update: {
    UpdatedEmail: ($, { value }) =>
      $.evolve({ form: (form) => InviteValidation.change(form, "email", value), error: null }),
    PickedRole: ($, { role }) => $.evolve({ role: () => role }),
    SubmittedInvite: ($) => {
      const form = InviteValidation.submit($.model.form);
      return Option.match(InviteValidation.validate(form).value, {
        onNone: () => $.evolve({ form: () => form }),
        onSome: ({ email }) =>
          $.evolve({ form: () => form, error: null }).run(
            Invite.make({ input: { email: email.trim().toLowerCase(), role: $.model.role } }),
          ),
      });
    },
    SucceededInvite: ($, { created }) =>
      $.evolve({ form: () => emptyForm(), error: null }).emit(
        InviteFormEvents.Invited({ created }),
      ),
    FailedInvite: ($, { reason }) => $.evolve({ error: reason }),
  },
  view: (h, model) => {
    const emailError = errorOf(InviteValidation.validate(model.form).fields.email);
    const inviting = h.isRunning(Invite);
    return Card(h).children(
      CardHeader(h).children(
        h.h2.class("text-sm font-semibold").children("Invite someone"),
        CardDescription(h, { class: "text-[13px]" }).children(
          "They sign in with this address. The invitation lasts 7 days.",
        ),
      ),
      CardContent(h).children(
        h.form
          .attr("aria-label", "Invite someone")
          .attr("novalidate", "")
          .on("submit", InviteFormMessage.SubmittedInvite())
          .children(
            FieldGroup(h, { class: "gap-4" }).children(
              Field(h, { class: "gap-2" }).children(
                FieldLabel(h).attr("for", "invite-email").children("Email"),
                Input(h, {
                  props: { value: model.form.values.email },
                  onUpdate: ({ value }) => InviteFormMessage.UpdatedEmail({ value }),
                }).attrs({
                  id: "invite-email",
                  type: "email",
                  autocomplete: "off",
                  placeholder: "ada@example.com",
                  "aria-required": "true",
                  ...describedBy("invite-email", emailError),
                }),
                Description(h, "invite-email", emailError, undefined),
              ),
              Field(h, { class: "gap-2" }).children(
                FieldLabel(h).attr("for", "invite-role").children("Role"),
                NativeSelect(h, {
                  value: model.role,
                  onChange: ({ value }) =>
                    InviteFormMessage.PickedRole({
                      role: Schema.is(Role)(value) ? value : "member",
                    }),
                })
                  .attrs({ id: "invite-role", ...describedBy("invite-role", null, "hint") })
                  .children(
                    Role.literals
                      .filter((role) => mayManage(h.props.viewerRole, role))
                      .toReversed()
                      .map((role) =>
                        NativeSelectOption(h).key(role).attr("value", role).children(role),
                      ),
                  ),
                Description(h, "invite-role", null, ROLE_HINT[model.role]),
              ),
              model.error !== null && ErrorAlert(h).children(model.error),
              Button(h, {
                class: "w-full",
                props: { type: "submit", disabled: inviting },
              }).children(inviting ? "Inviting…" : "Invite"),
            ),
          ),
      ),
    );
  },
});

/** The form with its Command provided; it needs `AutoClient`. */
export const InviteForm = InviteFormNoDeps.pipe(Component.provide(Invite.layer));
