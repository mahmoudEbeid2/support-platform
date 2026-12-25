import { headers } from "next/headers";
import { forbidden, redirect } from "next/navigation";
import { cache } from "react";
import { can, canEverywhere, type CurrentUser } from "@/core/permissions/can";
import { auth } from "./index";
import { loadCurrentUser } from "./context";
import { clientIp } from "./ip";

/** Who signed in, also when they still have to set up 2FA. Nearly everything needs `getUser` instead. */
export const getSignedIn = cache(async (): Promise<CurrentUser | null> => {
  const session = await auth();
  if (!session?.user?.id) return null;
  const user = await loadCurrentUser(session.user.id, session.user.sessionVersion);
  return user && { ...user, ip: clientIp(await headers()) };
});

const mustSetUp = (user: CurrentUser) => user.twoFactor.required && !user.twoFactor.on;

/** Reads the DB on every request, so a disabled user or changed role applies at once. Null for someone who must set up 2FA first. */
export async function getUser(): Promise<CurrentUser | null> {
  const user = await getSignedIn();
  return user && !mustSetUp(user) ? user : null;
}

/** For a connection that stays open: asks again who this is, with the rights of that moment. Null when nobody is signed in. */
export async function getUserLoader(): Promise<(() => Promise<CurrentUser | null>) | null> {
  const session = await auth();
  if (!session?.user?.id) return null;
  const { id, sessionVersion } = session.user;
  return async () => {
    const user = await loadCurrentUser(id, sessionVersion);
    return user && !mustSetUp(user) ? user : null;
  };
}

/** `settingUp`: only for the page where 2FA is set up. */
export async function requireUser({ settingUp = false } = {}): Promise<CurrentUser> {
  const user = await getSignedIn();
  if (user && mustSetUp(user) && !settingUp) redirect("/two-factor");
  if (user) return user;
  const path = (await headers()).get("x-path") ?? "/";
  redirect(path === "/" ? "/login" : `/login?next=${encodeURIComponent(path)}`);
}

/** First line of every protected page. */
export async function requirePage(permission: string, everywhere = false): Promise<CurrentUser> {
  const user = await requireUser();
  if (!(everywhere ? canEverywhere : can)(user, permission)) forbidden();
  return user;
}
