import { Pencil } from "lucide-react";
import { saveManualProviderAction } from "@/modules/monitoring/actions";
import { knownNames, type ProviderKind } from "@/modules/monitoring/providers/providers";
import type { getSiteProviders } from "@/modules/monitoring/providers/service";
import { FormDialog } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { Badge, Card, Field, Input, Notice, textLink } from "@/ui/kit";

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
              {canManage && (
                <FormDialog label="Edit" icon={<Pencil />} variant="ghost" title={LABELS[p.kind]} description="What you write here wins over what we find." action={saveManualProviderAction.bind(null, siteId, p.kind)} submit="Save" done="Saved.">
                  <Field label="Name" hint="Empty it to go back to the one we find.">
                    <Input name="name" defaultValue={p.manual ?? ""} maxLength={120} list={`known-${p.kind}`} autoComplete="off" />
                  </Field>
                  <datalist id={`known-${p.kind}`}>{knownNames(p.kind).map((n) => <option key={n} value={n} />)}</datalist>
                  {/* The registrar's account has its own card, "Where we pay". */}
                  {(p.kind !== "registrar" || p.notes) && (
                    <Field label="Account" hint="The email or login name used there. Never write a password here.">
                      <Input name="notes" defaultValue={p.notes ?? ""} maxLength={200} autoComplete="off" />
                    </Field>
                  )}
                </FormDialog>
              )}
            </li>
          ))}
        </ul>
        {data.error && <div className="mt-4"><Notice tone="warn" title="The last hosting lookup failed">{data.error}</Notice></div>}
      </Card>
    </section>
  );
}
