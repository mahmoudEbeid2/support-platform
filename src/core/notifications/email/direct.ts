import type { Email } from "./template";

// Mail that isn't about an event: it goes to one person, because someone asked for it.

export const inviteEmail = (o: { to: string; by: string; workspace: string; days: number; href: string }): Email => ({
  to: o.to, workspace: o.workspace, subject: `You're invited to ${o.workspace}`, title: `Join ${o.workspace}`,
  lines: [`${o.by} invited you to join ${o.workspace}.`, `The link works for ${o.days} days.`],
  actions: [{ label: "Accept invitation", href: o.href }], why: `You got this because ${o.by} invited this address.`,
});

const ASKED = "You got this because someone asked for it with this address.";
export const signInEmail = (o: { to: string; minutes: number; href: string; workspace?: string }): Email => ({
  to: o.to, workspace: o.workspace, subject: "Your sign-in link", lines: [`The link works once, for ${o.minutes} minutes.`, "If you didn't ask for it, ignore this email."],
  actions: [{ label: "Sign in", href: o.href }], why: ASKED,
});
export const resetEmail = (o: { to: string; minutes: number; href: string; workspace?: string }): Email => ({
  ...signInEmail(o), subject: "Reset your password", actions: [{ label: "Choose a new password", href: o.href }],
});

/** Never has the password, and never the PIN: that one goes another way. */
export const shareEmail = (o: { to: string; by: string; workspace: string; until: string; href: string }): Email => ({
  to: o.to, workspace: o.workspace, subject: `${o.by} shared a login with you`, category: "vault",
  lines: ["The link shows the username and the password one time. Open it when you are ready to save them.", `Ask ${o.by} for the PIN. It is not in this email.`],
  facts: [["Works until", o.until]], actions: [{ label: "Show the login", href: o.href }], why: `You got this because ${o.by} sent it to this address.`,
});

export const testEmail = (o: { to: string; by: string; workspace: string; provider: string }): Email => ({
  to: o.to, workspace: o.workspace, tone: "info", subject: `Test email from ${o.workspace}`, lines: [`${o.provider} works.`], facts: [["Sent by", o.by], ["Sent with", o.provider]],
  why: `You got this because ${o.by} tested the email settings.`,
});
