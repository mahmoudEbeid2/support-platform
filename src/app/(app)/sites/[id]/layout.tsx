import type { Metadata } from "next";
import { can } from "@/core/permissions/can";
import { rediscoverAction, setSiteArchivedAction, setSiteStatusAction } from "@/core/sites/actions";
import { modules } from "@/registry";
import { Crumb } from "@/ui/crumbs";
import { ActionButton } from "@/ui/form";
import { Badge, LinkButton, PageHeader, textLink } from "@/ui/kit";
import { Tabs } from "@/ui/nav";
import { loadSite } from "./load";

export async function generateMetadata({ params }: LayoutProps<"/sites/[id]">): Promise<Metadata> {
  return { title: (await loadSite((await params).id)).site.name };
}

export default async function SiteLayout({ params, children }: LayoutProps<"/sites/[id]">) {
  const { id } = await params;
  const { user, site } = await loadSite(id);
  const write = can(user, "core.sites.write", { siteId: id });
  const tabs = modules
    .flatMap((m) => m.siteTabs)
    .filter((t) => can(user, t.permission, { siteId: id }))
    .sort((a, b) => a.order - b.order)
    .map((t) => ({ label: t.label, href: `/sites/${id}/${t.key}` }));
  return (
    <>
      <Crumb href={`/sites/${id}`} name={site.name} />
      {tabs.map((t) => <Crumb key={t.href} href={t.href} name={t.label} />)}
      <PageHeader
        title={<>{site.name} <Badge tone={site.archivedAt ? "neutral" : site.status === "active" ? "ok" : "warn"}>{site.archivedAt ? "archived" : site.status}</Badge></>}
        sub={<a href={site.url} target="_blank" rel="noreferrer" className={textLink}>{site.domain}</a>}
      >
        {write && !site.archivedAt && (
          <>
            <ActionButton action={rediscoverAction.bind(null, id)} showOk>Re-run discovery</ActionButton>
            {site.status === "active" ? (
              <ActionButton action={setSiteStatusAction.bind(null, id, "paused")}>Pause</ActionButton>
            ) : (
              <ActionButton action={setSiteStatusAction.bind(null, id, "active")}>Resume</ActionButton>
            )}
          </>
        )}
        {can(user, "core.sites.delete", { siteId: id }) &&
          (site.archivedAt ? (
            <ActionButton action={setSiteArchivedAction.bind(null, id, false)}>Restore</ActionButton>
          ) : (
            <ActionButton action={setSiteArchivedAction.bind(null, id, true)} confirm={`Archive ${site.domain}? Its checks stop and it leaves the lists. The history stays, and you can restore it.`}>Archive</ActionButton>
          ))}
        {write && <LinkButton href={`/sites/${id}/edit`}>Edit</LinkButton>}
      </PageHeader>
      {tabs.length > 0 && <Tabs items={[{ label: "Overview", href: `/sites/${id}` }, ...tabs]} />}
      {children}
    </>
  );
}
