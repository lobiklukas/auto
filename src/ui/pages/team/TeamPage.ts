/** The team: its members with their roles, the pending invitations and the invite form. */
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Head, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { ErrorAlert, Notice } from "@/components/feedback";
import { Loading, PageHeader, ruledListClass, SectionHeader } from "@/components/layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CodeBlockCopyButton } from "@/components/ui/code-block";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { toast, ToastProvider } from "@/components/ui/sonner";
import { formatShortMinute, formatTimestamp } from "@/lib/format";
import { Icon } from "@/lib/icon";
import { UserIcon } from "@/lib/icons";
import { failureMessage } from "@/lib/results";
import {
  type Invitation,
  mayManage,
  type Member,
  Role,
  type Viewer,
  viewerRole,
} from "../../../domain/Team.ts";
import { GetSignInMethods, GetViewer, ListInvitations, ListMembers } from "../../team/queries.ts";
import { RemoveMember, RevokeInvitation, SetMemberRole } from "./commands.ts";
import { InviteForm } from "./InviteForm.ts";
import { TeamMessage, TeamModel } from "./TeamModel.ts";

type H = Html.H<TeamMessage>;

const rowClass = "flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3";

/** Who a row is about. Addresses wrap rather than truncate: two may differ only at the end. */
const Person = <A extends View.Children<TeamMessage>>(
  h: H,
  name: string,
  badge: string | null,
  ...detail: A
) =>
  h.div
    .class("flex min-w-0 flex-1 basis-56 flex-col gap-0.5")
    .children(
      h.div
        .class("flex min-w-0 items-center gap-2")
        .children(
          h.span.class("min-w-0 text-sm font-medium [overflow-wrap:anywhere]").children(name),
          badge !== null && Badge(h, { variant: "outline" }).children(badge),
        ),
      h.p
        .class("text-sm [overflow-wrap:anywhere] text-muted-foreground empty:hidden")
        .children(...detail),
    );

/** A row's role and actions: beside the person, or under them on a phone. */
const controlsClass = "flex items-center gap-2 max-sm:w-full";

const RemoveControls = (h: H, model: TeamModel, member: Member) =>
  model.confirmingRemove === member.id
    ? [
        Button(h, {
          variant: "destructive",
          size: "sm",
          props: { type: "button" },
          onPress: TeamMessage.ConfirmedRemove({ member }),
        })
          .attr("aria-label", `Confirm remove ${member.name}`)
          .children("Confirm remove"),
        Button(h, {
          variant: "ghost",
          size: "sm",
          props: { type: "button" },
          onPress: TeamMessage.ClickedKeep(),
        })
          .attr("aria-label", `Keep ${member.name}`)
          .children("Keep"),
      ]
    : [
        Button(h, {
          variant: "outline",
          size: "sm",
          props: { type: "button" },
          onPress: TeamMessage.ClickedRemove({ id: member.id }),
        })
          .attr("aria-label", `Remove ${member.name}`)
          .children("Remove"),
      ];

/** The role as a choice for those who may change it, else as text. Nobody changes themselves. */
const MemberRow = (h: H, model: TeamModel, viewer: Viewer, member: Member) => {
  const you = viewer.kind === "user" && viewer.member.id === member.id;
  const role = viewerRole(viewer);
  return h.li
    .key(member.id)
    .class(rowClass)
    .children(
      Person(h, member.name, you ? "You" : null, member.email !== member.name && member.email),
      !you && mayManage(role, member.role)
        ? h.div.class(controlsClass).children(
            NativeSelect(h, {
              value: member.role,
              size: "sm",
              disabled: h.isRunning(SetMemberRole),
              onChange: ({ value }) =>
                TeamMessage.PickedRole({
                  member,
                  role: Schema.is(Role)(value) ? value : member.role,
                }),
            })
              .attr("aria-label", `Role of ${member.name}`)
              .children(
                Role.literals
                  .filter((each) => mayManage(role, each))
                  .map((each) =>
                    NativeSelectOption(h).key(each).attr("value", each).children(each),
                  ),
              ),
            ...RemoveControls(h, model, member),
          )
        : h.span.class("text-sm text-muted-foreground").children(member.role),
    );
};

const InvitationRow = (h: H, viewer: Viewer, invitation: Invitation) =>
  h.li
    .key(invitation.id)
    .class(rowClass)
    .children(
      Person(
        h,
        invitation.email,
        null,
        `Invited by ${invitation.invitedBy}, expires `,
        h.time
          .attr("datetime", invitation.expiresAt)
          .attr("title", formatTimestamp(invitation.expiresAt))
          .class("whitespace-nowrap tabular-nums")
          .children(formatShortMinute(invitation.expiresAt)),
      ),
      h.div.class(controlsClass, "gap-4").children(
        h.span.class("text-sm text-muted-foreground").children(invitation.role),
        mayManage(viewerRole(viewer), invitation.role) &&
          Button(h, {
            variant: "outline",
            size: "sm",
            props: { type: "button" },
            onPress: TeamMessage.ClickedRevoke({ id: invitation.id, email: invitation.email }),
          })
            .attr("aria-label", `Revoke the invitation of ${invitation.email}`)
            .children("Revoke"),
      ),
    );

/** Without a way for users to sign in there is no team to manage, only how to get one. */
const SignInOff = (h: H) =>
  Empty(h, { class: "rounded-lg border border-dashed border-border py-10" }).children(
    EmptyHeader(h).children(
      EmptyMedia(h, { variant: "icon" }).children(Icon(h, UserIcon)),
      EmptyTitle(h).children("User sign-in is off"),
      EmptyDescription(h).children(
        "Set AUTO_AUTH_SECRET and Google, GitHub or Resend on the server to invite people. The README lists the settings.",
      ),
    ),
  );

/** The page as defined, requiring its Commands and queries. Tests resolve them by hand. */
export const TeamPageNoDeps = Html.component({
  name: "TeamPage",
  model: TeamModel,
  message: TeamMessage,
  queries: {
    methods: { query: GetSignInMethods, args: () => ({}) },
    viewer: { query: GetViewer, args: () => ({}) },
    members: { query: ListMembers, args: () => ({}) },
    invitations: { query: ListInvitations, args: () => ({}) },
  },
}).make({
  init: () => ({ confirmingRemove: null, error: null, unsent: null }),
  update: {
    Invited: ($, { created }) => {
      const invited = $.evolve({ error: null, unsent: created.email === "sent" ? null : created });
      return created.email === "sent"
        ? invited.send(
            ToastProvider,
            toast.success({
              id: `team-${created.invitation.id}`,
              title: `Emailed an invitation to ${created.invitation.email}`,
            }),
          )
        : invited;
    },
    PickedRole: ($, { member, role }) =>
      role === member.role
        ? $.model
        : $.evolve({ error: null }).run(SetMemberRole.make({ member, role })),
    ClickedRemove: ($, { id }) => $.evolve({ confirmingRemove: () => id }),
    ClickedKeep: ($) => $.evolve({ confirmingRemove: null }),
    ConfirmedRemove: ($, { member }) =>
      $.evolve({ confirmingRemove: null, error: null }).run(RemoveMember.make({ member })),
    ClickedRevoke: ($, { id, email }) =>
      $.evolve({ error: null, unsent: null }).run(RevokeInvitation.make({ id, email })),
    SucceededChange: ($, { key, title }) =>
      $.send(ToastProvider, toast.success({ id: `team-${key}`, title })),
    FailedChange: ($, { reason }) => $.evolve({ error: reason }),
  },
  head: () => [Head.title("Team")],
  view: (h, model) => {
    const { methods, viewer: viewerResult, members, invitations } = h.queries;
    const header = PageHeader(h, {
      title: "Team",
      description: "Everyone here can use every automation and secret of this server.",
    });
    const failure =
      failureMessage(methods) ??
      failureMessage(viewerResult) ??
      failureMessage(members) ??
      failureMessage(invitations);
    if (!AsyncResult.isSuccess(methods) || !AsyncResult.isSuccess(viewerResult)) {
      return h.div.children(
        header,
        failure === null ? Loading(h, "Loading the team…") : ErrorAlert(h).children(failure),
      );
    }
    if (methods.value.methods.length === 0) return h.div.children(header, SignInOff(h));
    const viewer = viewerResult.value;
    const people = AsyncResult.getOrElse(members, (): ReadonlyArray<Member> => []);
    const pending = AsyncResult.getOrElse(invitations, (): ReadonlyArray<Invitation> => []);
    const manages = mayManage(viewerRole(viewer), "member");
    const lists = h.div.class("flex min-w-0 flex-col gap-8").children(
      failure !== null && ErrorAlert(h).children(failure),
      model.error !== null && ErrorAlert(h).children(model.error),
      h.section.class("flex flex-col gap-3").children(
        SectionHeader(h, { title: "Members", count: people.length }),
        people.length === 0
          ? AsyncResult.isInitial(members)
            ? Loading(h, "Loading members…")
            : h.p
                .class("text-sm text-muted-foreground")
                .children("Nobody yet. Invite yourself as an owner first, then sign in.")
          : h.ul
              .attr("aria-label", "Member list")
              .class(ruledListClass)
              .children(people.map((member) => MemberRow(h, model, viewer, member))),
      ),
      pending.length > 0 &&
        h.section.class("flex flex-col gap-3").children(
          SectionHeader(h, { title: "Invitations", count: pending.length }),
          h.ul
            .attr("aria-label", "Invitation list")
            .class(ruledListClass)
            .children(pending.map((invitation) => InvitationRow(h, viewer, invitation))),
        ),
    );
    return h.div.children(
      header,
      manages
        ? h.div.class("grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]").children(
            lists,
            h.aside.class("flex min-w-0 flex-col gap-3 lg:sticky lg:top-20").children(
              InviteForm(h, {
                props: { viewerRole: viewerRole(viewer) },
                onEmit: { Invited: ({ created }) => TeamMessage.Invited({ created }) },
              }),
              model.unsent !== null &&
                Notice(h).children(
                  h.p.children(
                    `${model.unsent.invitation.email} is invited, but ${
                      model.unsent.email === "off"
                        ? "this server sends no emails"
                        : "the email could not be sent"
                    }. Send them this link to sign in:`,
                  ),
                  h.div
                    .class(
                      "mt-2 flex min-w-0 items-center gap-2 rounded-md border border-border bg-background py-1 pr-1 pl-2.5",
                    )
                    .children(
                      h.code
                        .class(
                          "min-w-0 flex-1 font-mono text-sm [overflow-wrap:anywhere] select-all",
                        )
                        .children(model.unsent.url),
                      CodeBlockCopyButton(h, {
                        key: "copy-invite-url",
                        props: { value: model.unsent.url },
                      }),
                    ),
                ),
            ),
          )
        : lists,
    );
  },
});

/** The page with its Commands and queries provided; they need `AutoClient`. */
export const TeamPage = TeamPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetSignInMethods.layer,
      GetViewer.layer,
      ListMembers.layer,
      ListInvitations.layer,
      SetMemberRole.layer,
      RemoveMember.layer,
      RevokeInvitation.layer,
    ),
  ),
);
