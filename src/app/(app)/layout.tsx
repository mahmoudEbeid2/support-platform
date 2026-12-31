import { cookies } from "next/headers";
import { confirmPasswordAction, logoutAction } from "@/core/auth/actions";
import { requireUser } from "@/core/auth/session";
import { getInbox } from "@/core/inbox/service";
import { db } from "@/core/db/client";
import { getLiveStatus, getSystemWarnings } from "@/core/jobs/service";
import { can } from "@/core/permissions/can";
import { navFor } from "@/core/permissions/nav";
import { getCoreSettings } from "@/core/settings/service";
import { listSites } from "@/core/sites/service";
import { unreadByChannel } from "@/modules/chat/service";
import { OpenMarks } from "@/modules/tickets/ui/open-badges";
import { testMailboxAction } from "@/modules/vault/actions";
import { searchVault } from "@/modules/vault/search";
import { PasswordPrompt } from "@/ui/confirm-password";
import { FlashToast } from "@/ui/flash";
import { Notice } from "@/ui/kit";
import { RAIL_COOKIE, railState } from "@/ui/rail";
import { Shell } from "@/ui/shell";

import { loadOpenTickets } from "./open-tickets";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const [warnings, live, sites, inbox, vault, unread, open, { quietFrom, quietTo }, jar] = await Promise.all([
    can(user, "core.jobs.read") ? getSystemWarnings(user) : [],
    getLiveStatus(user),
    can(user, "core.sites.read") ? listSites(user) : [],
    getInbox(user),
    can(user, "vault.read") ? searchVault(user) : [],
    can(user, "chat.read") ? unreadByChannel(user) : {},
    loadOpenTickets(),
    getCoreSettings(db, user.workspace.id),
    cookies(),
  ]);
  return (
    <Shell
      title={user.workspace.name}
      nav={navFor(user)}
      sites={sites.map(({ id, name, domain }) => ({ id, name, domain, marks: open?.[id] && <OpenMarks open={open[id]} /> }))}
      found={vault}
      testLogin={testMailboxAction}
      person={{ id: user.id, name: user.name, email: user.email, role: user.role.name }}
      live={live}
      inbox={inbox}
      quiet={{ from: quietFrom, to: quietTo, timezone: user.workspace.timezone }}
      unread={unread}
      rail={railState(jar.get(RAIL_COOKIE)?.value)}
      signOut={logoutAction}
    >
      {warnings.length > 0 && (
        <div className="mb-6 space-y-2">{warnings.map((w) => <Notice key={w} tone="error">{w}</Notice>)}</div>
      )}
      {children}
      <FlashToast />
      <PasswordPrompt confirm={confirmPasswordAction} />
    </Shell>
  );
}
