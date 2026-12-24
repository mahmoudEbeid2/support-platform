import { acceptChangeAction } from "@/modules/monitoring/actions";
import type { getSiteContent } from "@/modules/monitoring/content";
import { ActionButton } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { Badge, Card, Details, Notice, Table, textLink } from "@/ui/kit";

const NOT_YET = "Not checked yet. It runs once an hour, while the homepage answers.";
const count = (n: number | null | undefined) => (n == null ? null : <span className="num">{n.toLocaleString("en")}</span>);

export function SiteContent({ siteId, data: { sitemap, woo, noindex }, timezone, canAccept }: {
  siteId: string;
  data: Awaited<ReturnType<typeof getSiteContent>>;
  timezone: string;
  canAccept: boolean;
}) {
  const date = (d: Date | null | undefined) => (d ? formatDate(d, timezone) : null);
  const accept = (kind: "sitemap" | "woo", confirm: string) => (
    <ActionButton action={acceptChangeAction.bind(null, siteId, kind)} done="Accepted. This is the normal state now." confirm={confirm}>Intentional change</ActionButton>
  );
  const { seen } = sitemap;
  return (
    <div className="grid grid-cols-1 gap-4">
      <section id="sitemap" className="scroll-mt-20">
        <Card
          title="Pages"
          hint="The pages in the sitemap, compared with the normal ones"
          actions={sitemap.changed && canAccept && accept("sitemap", "Were these pages removed on purpose? The pages in the sitemap now become the normal ones, and the listed ones that are not found are ignored.")}
        >
          <div className="space-y-4">
            <Details
              items={[
                ["Visible to Google", noindex ? <Badge key="g" tone={noindex.hidden.length ? "bad" : "ok"}>{noindex.hidden.length ? "No" : "Yes"}</Badge> : "Not checked yet"],
                ["Pages now", count(seen?.count)],
                ["Missing", seen && (seen.missingCount ? <Badge key="m" tone="warn">{count(seen.missingCount)}</Badge> : "None")],
                ["Normal since", date(sitemap.baselineAt)],
                ["Sitemap", sitemap.url && <a href={sitemap.url} target="_blank" rel="noreferrer" className={`${textLink} break-all`}>{sitemap.url}</a>],
                ["Last read", date(seen?.takenAt)],
              ]}
            />
            {!!noindex?.hidden.length && <Notice tone="error" title="Hidden from Google">{`Found ${noindex.hidden.join(", and ")}.`}</Notice>}
            {sitemap.broken && <Notice tone="error" title="The sitemap is broken">{sitemap.broken}</Notice>}
            {!seen && !sitemap.broken && <p className="text-muted">{NOT_YET} {!sitemap.url && "No sitemap was found so far. You can enter its address under More, Edit details."}</p>}
            {seen && seen.missing.length > 0 && (
              <>
                <Table head={["Missing page", "Answer", "Still in the sitemap"]}>
                  {seen.missing.map((m) => (
                    <tr key={m.url}>
                      <td className="break-all">{m.url}</td>
                      <td>{m.status ? <Badge tone="bad"><span className="num">HTTP {m.status}</span></Badge> : <span className="text-muted">Not checked</span>}</td>
                      <td className="text-fg-2">{m.listed ? "Yes" : "No"}</td>
                    </tr>
                  ))}
                </Table>
                {seen.missingCount > seen.missing.length && <p className="type-hint text-hint">Showing {count(seen.missing.length)} of {count(seen.missingCount)}.</p>}
              </>
            )}
          </div>
        </Card>
      </section>
      {woo && (
        <section id="woo" className="scroll-mt-20">
          <Card
            title="Products"
            hint="WooCommerce products in each category, compared with the normal number"
            actions={woo.changed && canAccept && accept("woo", "Were these products removed on purpose? The current counts become the normal ones.")}
          >
            {woo.seen ? (
              <div className="space-y-4">
                <Details
                  items={[
                    ["Products now", count(woo.seen.total)],
                    ["Normal", count(woo.normalTotal)],
                    ["Normal since", date(woo.baselineAt)],
                    ["Last check", date(woo.seen.takenAt)],
                  ]}
                />
                {!woo.seen.available && <Notice tone="warn" title="The product list can't be read">{`The shop's Store API doesn't answer us (${woo.seen.reason}).${woo.categories.length ? " These are the last numbers we saw." : ""}`}</Notice>}
                {woo.categories.length > 0 && (
                  <Table head={["Category", "Normal", "Now"]}>
                    {woo.categories.map((c) => (
                      <tr key={c.id}>
                        <td>{c.name}</td>
                        <td>{count(c.normal) ?? "–"}</td>
                        <td>{c.dropped ? <Badge tone="bad">{c.now === null ? "Gone or empty" : <><span className="num">{c.now.toLocaleString("en")}</span>{c.normal !== null && <span className="num">(−{(c.normal - c.now).toLocaleString("en")})</span>}</>}</Badge> : (count(c.now) ?? "–")}</td>
                      </tr>
                    ))}
                  </Table>
                )}
              </div>
            ) : <p className="text-muted">{NOT_YET}</p>}
          </Card>
        </section>
      )}
    </div>
  );
}
