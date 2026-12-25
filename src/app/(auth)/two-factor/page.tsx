import type { Metadata } from "next";
import { logoutAction } from "@/core/auth/actions";
import { requireUser } from "@/core/auth/session";
import { AuthTitle } from "../title";
import { FirstSetup } from "./first-setup";

export const metadata: Metadata = { title: "Set up 2FA" };

/** Where people land who may see passwords and have no second step yet. */
export default async function TwoFactorPage() {
  const user = await requireUser({ settingUp: true });
  return (
    <>
      <AuthTitle title="Protect your account">You can see passwords of clients. So besides your own password, signing in needs a code from your phone.</AuthTitle>
      <FirstSetup on={user.twoFactor.on} />
      <form action={logoutAction} className="type-hint flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4 text-hint">
        <span className="wrap-anywhere">{user.email}</span>
        <button type="submit" className="rounded-control text-muted hover:text-fg">Sign out</button>
      </form>
    </>
  );
}
