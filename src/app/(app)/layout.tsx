import { cookies } from "next/headers";
import { logoutAction } from "@/core/auth/actions";
import { requireUser } from "@/core/auth/session";
import { getInbox } from "@/core/inbox/service";
import { getLiveStatus, getSystemWarnings } from "@/core/jobs/service";
import { can } from "@/core/permissions/can";
import { navFor } from "@/core/permissions/nav";
import { listSites } from "@/core/sites/service";
import { FlashToast } from "@/ui/flash";
import { Notice } from "@/ui/kit";
import { RAIL_COOKIE, railState } from "@/ui/rail";
import { Shell } from "@/ui/shell";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const [warnings, live, sites, inbox, jar] = await Promise.all([
    can(user, "core.jobs.read") ? getSystemWarnings(user) : [],
    getLiveStatus(user),
    can(user, "core.sites.read") ? listSites(user) : [],
    // Only tickets write to it for now.
    can(user, "tickets.read") ? getInbox(user) : null,
    cookies(),
  ]);
  return (
    <Shell
      title={user.workspace.name}
      nav={navFor(user)}
      sites={sites.map(({ id, name, domain }) => ({ id, name, domain }))}
      person={{ name: user.name, email: user.email, role: user.role.name }}
      live={live}
      inbox={inbox}
      rail={railState(jar.get(RAIL_COOKIE)?.value)}
      signOut={logoutAction}
    >
      {warnings.length > 0 && (
        <div className="mb-6 space-y-2">{warnings.map((w) => <Notice key={w} tone="error">{w}</Notice>)}</div>
      )}
      {children}
      <FlashToast />
    </Shell>
  );
}
