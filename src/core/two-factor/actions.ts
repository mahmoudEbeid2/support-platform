"use server";

import { errorMessage, mutate, type FormState } from "@/core/actions";
import { confirmedNow } from "@/core/auth/confirm-cookie";
import { startSession } from "@/core/auth/index";
import { requireUser } from "@/core/auth/session";
import { ConfirmError } from "@/core/errors";
import { qrPath } from "./qr";
import { endOtherSessions, finishTwoFactor, renewBackupCodes, startTwoFactor, turnOffTwoFactor } from "./service";

type Answer<T> = T & { error?: string; confirm?: true };
const failed = (err: unknown) => ({ error: errorMessage(err), ...(err instanceof ConfirmError && { confirm: true as const }) });

export async function startTwoFactorAction(): Promise<Answer<{ secret?: string; qr?: { size: number; path: string } }>> {
  try {
    const user = await requireUser({ settingUp: true });
    const { secret, uri } = await startTwoFactor(user, await confirmedNow(user));
    return { secret, qr: qrPath(uri) };
  } catch (err) {
    return failed(err);
  }
}

export async function finishTwoFactorAction(code: string): Promise<Answer<{ codes?: string[] }>> {
  try {
    const user = await requireUser({ settingUp: true });
    return { codes: await finishTwoFactor(user, String(code), await confirmedNow(user)) };
  } catch (err) {
    return failed(err);
  }
}

/** After the backup codes were saved. */
export async function finishSetupAction(): Promise<FormState> {
  return mutate(async () => {
    const user = await requireUser();
    await endOtherSessions(user);
    await startSession(user.id);
    return "2FA is on. You are signed out everywhere else.";
  });
}

export async function renewBackupCodesAction(): Promise<Answer<{ codes?: string[] }>> {
  try {
    const user = await requireUser();
    return { codes: await renewBackupCodes(user, await confirmedNow(user)) };
  } catch (err) {
    return failed(err);
  }
}

export async function turnOffTwoFactorAction(_: FormState, fd: FormData): Promise<FormState> {
  return mutate(async () => {
    await turnOffTwoFactor(await requireUser(), { password: String(fd.get("own-password") ?? ""), code: String(fd.get("code") ?? "") });
    return "2FA is off.";
  });
}
