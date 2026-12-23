import { acceptChangeAction } from "@/modules/monitoring/actions";
import type { getSiteContent } from "@/modules/monitoring/content";
import { ActionButton } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { Badge, Card, Details, Notice, Table, textLink } from "@/ui/kit";

const NOT_YET = "Not checked yet. It runs once an hour, while the homepage answers.";

export function SiteContent({ siteId, data: { sitemap, woo, noindex }, timezone, canAccept }: {
  siteId: string;
  data: Awaited<ReturnType<typeof getSiteContent>>;
  timezone: string;
  canAccept: boolean;
}) {
  const date = (d: Date | null | undefined) => (d ? formatDate(d, timezone) : null);
  const accept = (kind: "sitemap" | "woo", confirm: string) => (
    <ActionButton action={acceptChangeAction.bind(null, siteId, kind)} confirm={confirm}>Intentional change</ActionButton>
  );
  return (
    <>
      <section id="sitemap" className="scroll-mt-6">
        <Card
          title="Sitemap"
          actions={sitemap.changed && canAccept && accept("sitemap", "Were these pages removed on purpose? The pages in the sitemap now become the normal ones, and the listed ones that are not found are ignored.")}
        >
          <div className="space-y-4">
            <Details
              items={[
                ["URL", sitemap.url && <a href={sitemap.url} target="_blank" rel="noreferrer" className={`${textLink} break-all`}>{sitemap.url}</a>],
                ["Pages", sitemap.seen?.count.toLocaleString("en")],
                ["Last read", date(sitemap.seen?.takenAt)],
                ["Compared with", sitemap.baselineAt && `the pages since ${date(sitemap.baselineAt)}`],
              ]}
            />
            {sitemap.broken && <Notice tone="error">Now {sitemap.broken}</Notice>}
            {!sitemap.seen && !sitemap.broken && <p className="text-muted">{NOT_YET} {!sitemap.url && "No sitemap was found so far. You can enter its URL in the site's settings."}</p>}
            {sitemap.seen && sitemap.seen.missing.length > 0 && (
              <>
                <Table head={["Page not found", "Answer", "In the sitemap"]}>
                  {sitemap.seen.missing.map((m) => (
                    <tr key={m.url}>
                      <td className="break-all">{m.url}</td>
                      <td className="whitespace-nowrap">{m.status ? `HTTP ${m.status}` : "not checked"}</td>
                      <td>{m.listed ? "yes" : "no"}</td>
                    </tr>
                  ))}
                </Table>
                {sitemap.seen.missingCount > sitemap.seen.missing.length && (
                  <p className="text-xs text-muted">Showing {sitemap.seen.missing.length} of {sitemap.seen.missingCount.toLocaleString("en")}.</p>
                )}
              </>
            )}
          </div>
        </Card>
      </section>
      {woo && (
        <section id="woo" className="scroll-mt-6">
          <Card
            title="WooCommerce products"
            actions={woo.changed && canAccept && accept("woo", "Were these products removed on purpose? The current counts become the normal ones.")}
          >
            {woo.seen ? (
              <div className="space-y-4">
                <Details
                  items={[
                    ["Products", woo.seen.total === null ? null : `${woo.seen.total.toLocaleString("en")}${woo.normalTotal ? ` (normal: ${woo.normalTotal.toLocaleString("en")})` : ""}`],
                    ["Last check", date(woo.seen.takenAt)],
                    ["Normal since", date(woo.baselineAt)],
                  ]}
                />
                {!woo.seen.available && <Notice tone="warn">Not available: the shop&apos;s Store API doesn&apos;t answer us ({woo.seen.reason}).{woo.categories.length > 0 && " These are the last counts we saw."}</Notice>}
                {woo.categories.length > 0 && (
                  <Table head={["Category", "Normal", "Now"]}>
                    {woo.categories.map((c) => (
                      <tr key={c.id}>
                        <td>{c.name}</td>
                        <td>{c.normal ?? "–"}</td>
                        <td>{c.dropped ? <Badge tone="bad">{c.now ?? "gone or empty"}</Badge> : (c.now ?? "–")}</td>
                      </tr>
                    ))}
                  </Table>
                )}
              </div>
            ) : <p className="text-muted">{NOT_YET}</p>}
          </Card>
        </section>
      )}
      <Card title="Visible to Google">
        {noindex ? (
          <div className="space-y-2">
            <Badge tone={noindex.hidden.length ? "bad" : "good"}>{noindex.hidden.length ? "hidden" : "yes"}</Badge>
            {noindex.hidden.map((h) => <p key={h}>Found {h}.</p>)}
            <p className="text-xs text-muted">Last check {date(noindex.takenAt)}</p>
          </div>
        ) : <p className="text-muted">{NOT_YET}</p>}
      </Card>
    </>
  );
}
