import type { ProviderKind } from "@/modules/monitoring/providers/providers";
import type { getSiteProviders } from "@/modules/monitoring/providers/service";
import { formatDate } from "@/ui/format";
import { Badge, Card, Notice, textLink } from "@/ui/kit";
import { EditProvider } from "./provider-forms";

const LABELS: Record<ProviderKind, string> = { registrar: "Registrar", hosting: "Hosting", dns: "DNS", email: "Email" };

export function SiteProviders({ siteId, data, timezone, canManage }: {
  siteId: string;
  data: Awaited<ReturnType<typeof getSiteProviders>>;
  timezone: string;
  canManage: boolean;
}) {
  return (
    <section id="providers" className="scroll-mt-20">
      <Card title="Providers" hint={data.checkedAt ? `Found automatically, once a day. Last search: ${formatDate(data.checkedAt, timezone)}` : "Found automatically, once a day. Not searched yet"}>
        <ul className="divide-y divide-line">
          {data.items.map((p) => (
            <li key={p.kind} className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
              <div className="min-w-0 space-y-1">
                <p className="type-hint text-muted">{LABELS[p.kind]}</p>
                <div className="flex flex-wrap items-center gap-2">
                  {p.url ? <a href={p.url} target="_blank" rel="noreferrer" className={textLink}>{p.name}</a> : <span className={p.name ? "type-label" : "text-muted"}>{p.name ?? "Not known"}</span>}
                  {p.source === "manual" && <Badge>By hand</Badge>}
                  {p.kind === "hosting" && data.proxy && p.source === "auto" && <span className="type-hint text-muted">The real host is hidden</span>}
                </div>
                {p.source === "manual" && p.detected && p.detected !== p.name && <p className="type-hint text-muted">Found: {p.detected}</p>}
                {p.raw && p.raw !== p.name && <p className="type-hint break-words text-hint">{p.raw}</p>}
                {p.notes && <p className="break-words text-fg-2">Account: {p.notes}</p>}
              </div>
              {canManage && <EditProvider siteId={siteId} provider={p} />}
            </li>
          ))}
        </ul>
        {data.error && <div className="mt-4"><Notice tone="warn" title="The last hosting lookup failed">{data.error}</Notice></div>}
      </Card>
    </section>
  );
}
