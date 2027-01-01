import type { ReactNode } from "react";
import { EmailOff } from "@/core/notifications/email-off";
import { can, canEverywhere, type CurrentUser } from "@/core/permissions/can";
import { PageHeader } from "@/ui/kit";
import { SectionNav, type Section } from "./section-nav";

/** The settings that have a page of their own. */
const PAGES = [
  { href: "/admin/settings/email", label: "Email", permission: "settings.email" },
  { href: "/admin/settings/email/preview", label: "Email preview", permission: "settings.email", ownerOnly: true },
  { href: "/admin/settings/email/cleanup", label: "Cleanup policies", permission: "vault.cleanup", everywhere: true },
  { href: "/admin/settings/telegram", label: "Telegram", permission: "settings.email" },
  { href: "/admin/settings/notifications", label: "Notifications", permission: "core.settings.manage" },
  { href: "/admin/settings/security", label: "Security", permission: "core.settings.manage", ownerOnly: true },
  { href: "/admin/settings/teams", label: "Teams", permission: "teams.manage" },
];

/** Every settings page: the title, the menu and the content. `sections` are parts of the general page. */
export function SettingsFrame({ user, here, title, sub, action, sections, children }: { user: CurrentUser; here: string; title: string; sub: string; action?: ReactNode; sections?: Section[]; children: ReactNode }) {
  const pages: Section[] = [
    ...(!sections && can(user, "core.settings.manage") ? [{ id: "/admin/settings", label: "General", href: "/admin/settings" }] : []),
    ...PAGES.filter((p) => (p.everywhere ? canEverywhere : can)(user, p.permission) && (!p.ownerOnly || user.isOwner)).map((p) => ({ id: p.href, label: p.label, href: p.href })),
    ...(sections ?? []),
  ];
  return (
    <>
      <PageHeader title={title} sub={sub}>{action}</PageHeader>
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[12rem_minmax(0,1fr)]">
        <SectionNav items={pages} here={here} />
        <div className="min-w-0 max-w-4xl space-y-6 *:scroll-mt-20"><EmailOff user={user} />{children}</div>
      </div>
    </>
  );
}
