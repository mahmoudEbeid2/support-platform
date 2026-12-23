import { headers } from "next/headers";
import { forbidden, redirect } from "next/navigation";
import { cache } from "react";
import { can, canEverywhere, type CurrentUser } from "@/core/permissions/can";
import { auth } from "./index";
import { loadCurrentUser } from "./context";
import { clientIp } from "./ip";

/** Reads the DB on every request, so a disabled user or changed role applies at once. */
export const getUser = cache(async (): Promise<CurrentUser | null> => {
  const session = await auth();
  if (!session?.user?.id) return null;
  const user = await loadCurrentUser(session.user.id, session.user.sessionVersion);
  return user && { ...user, ip: clientIp(await headers()) };
});

export async function requireUser(): Promise<CurrentUser> {
  const user = await getUser();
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
