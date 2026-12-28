import { forbidden } from "next/navigation";
import { can } from "@/core/permissions/can";
import { siteFormOptions } from "../../form-options";
import { SiteForm } from "../../site-form";
import { loadSite } from "../load";

export default async function EditSitePage({ params }: PageProps<"/sites/[id]/edit">) {
  const { id } = await params;
  const { user, site } = await loadSite(id);
  if (!can(user, "core.sites.write", { siteId: id })) forbidden();
  const { name, domain, url, clientId, sitemapUrl, platform, hasWoocommerce, externalId, notes } = site;
  return (
    <SiteForm
      siteId={id}
      discovery={site.discovery}
      {...(await siteFormOptions(user, site))}
      values={{
        name, domain, url, clientId, sitemapUrl, platform, hasWoocommerce, externalId, notes,
        links: site.links.map((l) => ({ type: l.type, label: l.label, url: l.url, color: l.color })),
        access: site.access.map((a) => ({ userId: a.userId, responsibilities: a.responsibilities })),
      }}
    />
  );
}
