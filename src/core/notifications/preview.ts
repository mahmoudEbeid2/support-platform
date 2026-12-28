import { ForbiddenError, UserError } from "@/core/errors";
import type { CurrentUser } from "@/core/permissions/can";
import { checkTestLimit, emailConfigured } from "@/core/settings/sending";
import { emailHtml, emailText } from "./email/template";
import { sampleEmails } from "./samples";
import { sendDirectEmail } from "./service";

const mine = (user: CurrentUser) => {
  if (!user.isOwner) throw new ForbiddenError();
  return sampleEmails({ to: user.email, by: user.name || user.email, workspace: user.workspace.name, timezone: user.workspace.timezone });
};

/** Every email the app sends, with made-up news. Owners only. */
export const previewEmails = (user: CurrentUser) => mine(user).map(({ key, label, email }) => ({ key, label, subject: email.subject, html: emailHtml(email), text: emailText(email) }));

/** One of them, to whoever asks for it and nobody else. */
export async function sendPreview(user: CurrentUser, key: string) {
  const sample = mine(user).find((s) => s.key === key);
  if (!sample) throw new UserError("Choose an email.");
  if (!(await emailConfigured(user.workspace.id))) throw new UserError("Email isn't set up yet. Fill in SMTP or Resend first.");
  await checkTestLimit(user);
  await sendDirectEmail(user.workspace.id, "test", { ...sample.email, subject: `Sample: ${sample.email.subject}` }).catch((err: Error) => {
    throw new UserError(`The email could not be sent: ${err.message}`);
  });
  return `Sent to ${user.email}. Check that it arrived, also under spam.`;
}
