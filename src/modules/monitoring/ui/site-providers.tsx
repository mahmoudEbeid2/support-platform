import { saveManualProviderAction } from "@/modules/monitoring/actions";
import { knownNames, type ProviderKind } from "@/modules/monitoring/providers/providers";
import type { getSiteProviders } from "@/modules/monitoring/providers/service";
import { ActionForm } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { Badge, buttonStyle, Card, Field, Input, Notice, textLink } from "@/ui/kit";

const LABELS: Record<ProviderKind, string> = { registrar: "Registrar", hosting: "Hosting", dns: "DNS", email: "Email" };

export function SiteProviders({ siteId, data, timezone, canManage }: {
  siteId: string;
  data: Awaited<ReturnType<typeof getSiteProviders>>;
  timezone: string;
  canManage: boolean;
}) {
  return (
    <section id="providers" className="scroll-mt-6">
      <Card title="Providers">
        <ul className="divide-y divide-line">
          {data.items.map((p) => (
            <li key={p.kind} className="py-3 first:pt-0">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="w-24 text-muted">{LABELS[p.kind]}</span>
                {p.url ? <a href={p.url} target="_blank" rel="noreferrer" className={textLink}>{p.name}</a> : <span className="font-medium">{p.name ?? "Unknown"}</span>}
                {p.kind === "hosting" && data.proxy && p.source === "auto" && <span className="text-muted">(real host hidden)</span>}
                {p.source && <Badge tone={p.source === "manual" ? "warn" : "neutral"}>{p.source}</Badge>}
              </div>
              {p.source === "manual" && p.detected && p.detected !== p.name && <p className="mt-1 text-xs text-muted">Detected: {p.detected}</p>}
              {p.raw && <p className="mt-1 text-xs break-words text-muted">{p.raw}</p>}
              {p.notes && <p className="mt-1 break-words">Account: {p.notes}</p>}
              {canManage && (
                <details className="mt-2">
                  <summary className={`${buttonStyle({ variant: "outline" })} cursor-pointer list-none`} aria-label={`Edit ${LABELS[p.kind]}`}>Edit</summary>
                  <ActionForm action={saveManualProviderAction.bind(null, siteId, p.kind)} submit="Save" className="mt-3 max-w-md space-y-4">
                    <Field label={`${LABELS[p.kind]} by hand`} hint="Wins over the detected one. Empty it to go back.">
                      <Input name="name" defaultValue={p.manual ?? ""} maxLength={120} list={`known-${p.kind}`} autoComplete="off" />
                    </Field>
                    <datalist id={`known-${p.kind}`}>{knownNames(p.kind).map((n) => <option key={n} value={n} />)}</datalist>
                    <Field label="Account" hint="The email or login name used there. Never write a password here.">
                      <Input name="notes" defaultValue={p.notes ?? ""} maxLength={200} autoComplete="off" />
                    </Field>
                  </ActionForm>
                </details>
              )}
            </li>
          ))}
        </ul>
        {data.error && <Notice tone="warn">The last hosting lookup failed: {data.error}</Notice>}
        <p className="mt-3 text-xs text-muted">
          {data.checkedAt ? `Last search: ${formatDate(data.checkedAt, timezone)}. ` : "Not searched yet. "}
          It runs once a day, and with &quot;Refresh domain data&quot;.
        </p>
      </Card>
    </section>
  );
}
