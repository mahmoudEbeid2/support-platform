"use server";

import { AuthError } from "next-auth";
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
import { signIn, signOut } from "./index";
import { clientIp } from "./ip";
import { loginMessage } from "./login-message";
import { allowAttempt, loginTries } from "./rate-limit";
import { safeNext } from "./safe-next";
import { getUser, requireUser } from "./session";

const TOO_MANY = "Too many attempts. Wait 15 minutes and try again.";
const ip = async () => clientIp(await headers());

async function trySignIn(provider: "password" | "magic", data: Record<string, string>, remember = false) {
  try {
    await signIn(provider, data, remember);
    return true;
  } catch (err) {
    if (err instanceof AuthError) return false;
    throw err;
  }
}

export async function passwordLoginAction(_: FormState, fd: FormData): Promise<FormState> {
  const { email = "", password = "", next, remember } = formFields(fd);
  if (!(await trySignIn("password", { email, password }, remember === "on"))) {
    return { error: loginMessage(await loginTries(await ip(), emailSchema.safeParse(email).data)) };
  }
  redirect(safeNext(next));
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
  if (!(await trySignIn("magic", { token: String(token) }, fd.get("remember") === "on"))) return { error: "This link is no longer valid. Ask for a new one." };
  redirect("/");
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
  await trySignIn("magic", { token: magic });
  redirect("/"); // Lands on the login page if the sign-in didn't work.
}

/** The own password again, before something that matters. Counts for a while. */
export async function confirmPasswordAction(password: string): Promise<FormState> {
  return mutate(async () => rememberConfirmed(await requireUser(), String(password)));
}

export async function logoutAction() {
  const user = await getUser();
  if (user) await logUserAction(db, user, { action: "auth.logout", target: { type: "user", id: user.id, name: user.email } });
  await signOut({ redirect: false });
  redirect("/login");
}
