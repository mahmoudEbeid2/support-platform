import { cookies } from "next/headers";
import type { CurrentUser } from "@/core/permissions/can";
import { CONFIRM_MINUTES, confirmPassword, isConfirmed } from "./confirm";

const NAME = "support-confirmed";

/** Whether the person behind this request typed their password lately. */
export const confirmedNow = async (user: CurrentUser) => ({ confirmed: await isConfirmed(user, (await cookies()).get(NAME)?.value) });

export async function rememberConfirmed(user: CurrentUser, password: string) {
  const value = await confirmPassword(user, password);
  (await cookies()).set(NAME, value, { httpOnly: true, sameSite: "strict", secure: process.env.AUTH_URL?.startsWith("https://") ?? false, maxAge: CONFIRM_MINUTES * 60, path: "/" });
}
