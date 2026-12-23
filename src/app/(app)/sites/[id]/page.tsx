import { formatDate } from "@/ui/format";
import { Badge, Card, Details, Notice, textLink } from "@/ui/kit";
import { loadSite } from "./load";

export default async function SitePage({ params }: PageProps<"/sites/[id]">) {
  const { user, site } = await loadSite((await params).id);
  const tz = user.workspace.timezone;
  const d = site.discovery;
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title="Details">
        <Details
          items={[
            ["Client", site.client?.name],
            ["URL", site.url],
            ["Platform", site.platform === "wordpress" ? `WordPress${site.hasWoocommerce ? " + WooCommerce" : ""}` : site.platform],
            ["Sitemap", site.sitemapUrl],
            ["Final host", site.finalHost],
            ...(site.internal ? [["External ID", site.externalId] as [string, string | null]] : []),
            ["Added", formatDate(site.createdAt, tz)],
          ]}
        />
      </Card>
      <Card title="Last discovery">
        {d ? (
          <div className="space-y-4">
            <Details
              items={[
                ["Checked", formatDate(d.at, tz)],
                ["Homepage", d.reachable ? `HTTP ${d.httpStatus}` : "Not reachable"],
                ["Domain expires", formatDate(d.domainExpiresAt, tz, false)],
                ["SSL expires", formatDate(d.sslValidTo, tz, false)],
              ]}
            />
            {d.warnings.map((w) => <Notice key={w} tone="warn">{w}</Notice>)}
          </div>
        ) : (
          <p className="text-muted">Discovery hasn&apos;t run for this site yet.</p>
        )}
      </Card>
      {site.internal && (
        <>
          <Card title="Links">
            {site.links.length ? (
              <ul className="space-y-2">
                {site.links.map((l) => (
                  <li key={l.id} className="flex items-center gap-2">
                    {l.color && <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: l.color }} />}
                    <a href={l.url} target="_blank" rel="noreferrer" className={`${textLink} min-w-0 truncate`}>{l.label || l.url}</a>
                    <Badge>{l.type.replace("_", " ")}</Badge>
                  </li>
                ))}
              </ul>
            ) : <p className="text-muted">No links.</p>}
          </Card>
          <Card title="Team">
            {site.access.length ? (
              <ul className="space-y-2">
                {site.access.map((a) => <li key={a.userId} className="flex items-center gap-2">{a.name || a.email}{a.responsibility && <Badge>{a.responsibility}</Badge>}</li>)}
              </ul>
            ) : <p className="text-muted">Nobody is assigned.</p>}
          </Card>
          <Card title="Internal notes" className="lg:col-span-2">
            <p className="break-words whitespace-pre-wrap">{site.notes || <span className="text-muted">No notes.</span>}</p>
          </Card>
        </>
      )}
    </div>
  );
}
