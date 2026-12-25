/** The emails auto sends, as text and HTML. */
import type { Invitation } from "../domain/Team.ts";

export type EmailMessage = {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
};

const escapeHtml = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** One paragraph, one button, one footnote. */
const message = (email: {
  readonly to: string;
  readonly subject: string;
  readonly body: string;
  readonly action: { readonly label: string; readonly url: string };
  readonly footnote: string;
}): EmailMessage => ({
  to: email.to,
  subject: email.subject,
  text: `${email.body}\n\n${email.action.label}: ${email.action.url}\n\n${email.footnote}\n`,
  html: `<!doctype html>
<html><body style="margin:0;padding:32px 16px;font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#171717">
<div style="max-width:440px;margin:0 auto">
<p style="font-size:15px;line-height:22px;margin:0 0 24px">${escapeHtml(email.body)}</p>
<p style="margin:0 0 24px"><a href="${escapeHtml(email.action.url)}" style="display:inline-block;background:#171717;color:#ffffff;text-decoration:none;font-size:14px;font-weight:500;padding:10px 16px;border-radius:8px">${escapeHtml(email.action.label)}</a></p>
<p style="font-size:13px;line-height:20px;color:#666666;margin:0">${escapeHtml(email.footnote)}</p>
</div>
</body></html>`,
});

export const invitationEmail = (invitation: Invitation, url: string): EmailMessage => {
  const inviter = oneLine(invitation.invitedBy);
  const { host } = new URL(url);
  return message({
    to: invitation.email,
    subject: `${inviter} invited you to auto`,
    body: `${inviter} invited you to join auto on ${host}.`,
    action: { label: "Sign in to auto", url },
    footnote: `Sign in with ${invitation.email}. The invitation ends on ${invitation.expiresAt.slice(0, 10)}. If you did not expect it, ignore this email.`,
  });
};

export const signInEmail = (to: string, url: string): EmailMessage =>
  message({
    to,
    subject: "Sign in to auto",
    body: `Use this link to sign in to auto on ${new URL(url).host}.`,
    action: { label: "Sign in", url },
    footnote: "The link works once, for 10 minutes. If you did not ask for it, ignore this email.",
  });
