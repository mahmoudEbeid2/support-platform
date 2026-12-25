"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { errorMessage, formFields, mutate, type FormState } from "@/core/actions";
import { logUserAction } from "@/core/activity/service";
import { db } from "@/core/db/client";
import { emailConfigured } from "@/core/settings/sending";
import { acceptInvitation, requestLoginLink, resetPassword } from "@/core/users/service";
import { email as emailSchema } from "@/core/validation";
import { rememberConfirmed } from "./confirm-cookie";
import { firstStep, forgetFirstStep, rememberFirstStep } from "./first-step";
import { signOut, startSession } from "./index";
import { clientIp } from "./ip";
import { signInWithCode, signInWithMagicToken, signInWithPassword, type SignedIn } from "./login";
import { loginMessage } from "./login-message";
import { allowAttempt, loginTries } from "./rate-limit";
import { safeNext } from "./safe-next";
import { getSignedIn, requireUser } from "./session";
import { createAuthToken } from "./tokens";

const TOO_MANY = "Too many attempts. Wait 15 minutes and try again.";
const ip = async () => clientIp(await headers());

/** The person's email and password, or the link, were right. Signs in, or asks for the code first. */
async function goOn(user: SignedIn, remember: boolean, next = "/"): Promise<never> {
  if (!user.needsCode) {
    await startSession(user.id, remember);
    redirect(safeNext(next));
  }
  await rememberFirstStep({ token: await createAuthToken(db, user.id, "code"), remember, next: safeNext(next) });
  redirect("/login/code");
}

export async function passwordLoginAction(_: FormState, fd: FormData): Promise<FormState> {
  const { email = "", password = "", next, remember } = formFields(fd);
  const user = await signInWithPassword(email, password, await ip());
  if (!user) return { error: loginMessage(await loginTries(await ip(), emailSchema.safeParse(email).data)) };
  return goOn(user, remember === "on", next);
}

async function requestLink(fd: FormData, kind: "magic" | "reset"): Promise<FormState> {
  // The page doesn't offer it then. This is for a page that was open before.
  if (!(await emailConfigured())) return { error: "This isn't available. Ask an admin for help." };
  const parsed = emailSchema.safeParse(fd.get("email"));
  if (!parsed.success) return { error: "Enter a valid email." };
  if (!(await allowAttempt("email", await ip(), parsed.data))) return { error: TOO_MANY };
  // After the response, so its timing doesn't reveal whether the account exists.
  after(() => requestLoginLink(parsed.data, kind).catch((err: Error) => console.error("[auth] email failed:", err.message)));
  return { ok: "If this email has an account, a link is on its way." };
}

export async function requestMagicAction(_: FormState, fd: FormData) {
  return requestLink(fd, "magic");
}

export async function requestResetAction(_: FormState, fd: FormData) {
  return requestLink(fd, "reset");
}

export async function magicLoginAction(token: string, _: FormState, fd: FormData): Promise<FormState> {
  const user = await signInWithMagicToken(String(token), await ip());
  if (!user) return { error: "This link is no longer valid. Ask for a new one." };
  return goOn(user, fd.get("remember") === "on");
}

/** The second step of signing in. */
export async function codeLoginAction(_: FormState, fd: FormData): Promise<FormState> {
  const first = await firstStep();
  let user: Awaited<ReturnType<typeof signInWithCode>>;
  try {
    user = first ? await signInWithCode(first.token, String(fd.get("code") ?? ""), await ip()) : "expired";
  } catch (err) {
    // Such as another VAULT_KEY on the server. Backup codes still work then.
    return { error: `${errorMessage(err)} You can still use a backup code.` };
  }
  if (user === "expired") return { error: "That took too long. Go back and sign in again." };
  if (user === "limited") return { error: TOO_MANY };
  if (!user) return { error: "That code isn't right. Each code works once: wait for the next one, or use a backup code." };
  await forgetFirstStep();
  await startSession(user.id, first!.remember);
  redirect(safeNext(first!.next));
}

export async function resetPasswordAction(token: string, _: FormState, fd: FormData): Promise<FormState> {
  try {
    const address = await ip();
    if (!(await allowAttempt("token", address))) return { error: TOO_MANY };
    await resetPassword(String(token), String(fd.get("password") ?? ""), address);
  } catch (err) {
    return { error: errorMessage(err) };
  }
  redirect("/login?reset=1");
}

export async function acceptInviteAction(token: string, _: FormState, fd: FormData): Promise<FormState> {
  let magic: string;
  try {
    const address = await ip();
    if (!(await allowAttempt("token", address))) return { error: TOO_MANY };
    magic = await acceptInvitation(String(token), formFields(fd), address);
  } catch (err) {
    return { error: errorMessage(err) };
  }
  const user = await signInWithMagicToken(magic, await ip());
  if (!user) redirect("/login");
  return goOn(user, false);
}

/** The own password again, before something that matters. Counts for a while. */
export async function confirmPasswordAction(password: string): Promise<FormState> {
  return mutate(async () => rememberConfirmed(await requireUser(), String(password)));
}

export async function logoutAction() {
  const user = await getSignedIn();
  if (user) await logUserAction(db, user, { action: "auth.logout", target: { type: "user", id: user.id, name: user.email } });
  await signOut({ redirect: false });
  redirect("/login");
}
