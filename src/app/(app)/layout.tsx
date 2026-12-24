import { logoutAction } from "@/core/auth/actions";
import { requireUser } from "@/core/auth/session";
import { getSystemWarnings } from "@/core/jobs/service";
import { can } from "@/core/permissions/can";
import { navFor } from "@/core/permissions/nav";
import { Button, Notice } from "@/ui/kit";
import { Sidebar } from "@/ui/nav";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const nav = navFor(user);
  const warnings = can(user, "core.jobs.read") ? await getSystemWarnings(user) : [];
  return (
    <div className="md:flex">
      <Sidebar
        title={user.workspace.name}
        groups={[{ items: nav.main }, { label: "Admin", items: nav.admin }]}
        footer={
          <div className="mt-6 border-t border-line px-2 pt-4">
            <p className="truncate font-medium">{user.name || user.email}</p>
            <p className="truncate text-xs text-muted">{user.role.name}</p>
            <form action={logoutAction}><Button type="submit" variant="ghost" className="-ms-2">Sign out</Button></form>
          </div>
        }
      />
      <main className="min-w-0 flex-1 px-5 py-6 md:px-8">
        <div className="mx-auto max-w-6xl">
          {warnings.length > 0 && (
            <div className="mb-5 space-y-2">{warnings.map((w) => <Notice key={w} tone="error">{w}</Notice>)}</div>
          )}
          {children}
        </div>
      </main>
    </div>
  );
}
