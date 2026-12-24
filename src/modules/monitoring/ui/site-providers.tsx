import { Pencil } from "lucide-react";
import type { ReactNode } from "react";
import { saveManualProviderAction, saveWhereWePayAction } from "@/modules/monitoring/actions";
import { knownNames, type ProviderKind } from "@/modules/monitoring/providers/providers";
import type { getSiteProviders } from "@/modules/monitoring/providers/service";
import { FormDialog } from "@/ui/form";
import { Field, Input, Textarea } from "@/ui/kit";
import { Tooltip } from "@/ui/tooltip";
import { Company } from "./bought-at";

export type Providers = Awaited<ReturnType<typeof getSiteProviders>>;
export type ProviderItem = Providers["items"][number];

const LABELS: Record<ProviderKind, string> = { registrar: "Registrar", hosting: "Hosting", dns: "DNS provider", email: "Email provider" };

/** What someone writes here wins over what we find. */
export const EditProvider = ({ siteId, provider: p, compact }: { siteId: string; provider: ProviderItem; compact?: boolean }) => (
  <FormDialog label={compact ? `Edit ${LABELS[p.kind]}` : "Edit"} icon={<Pencil />} compact={compact} variant="ghost" title={LABELS[p.kind]} description="What you write here wins over what we find." action={saveManualProviderAction.bind(null, siteId, p.kind)} submit="Save" done="Saved.">
    <Field label="Name" hint="Empty it to go back to the one we find.">
      <Input name="name" defaultValue={p.manual ?? ""} maxLength={120} list={`known-${p.kind}`} autoComplete="off" />
    </Field>
    <datalist id={`known-${p.kind}`}>{knownNames(p.kind).map((n) => <option key={n} value={n} />)}</datalist>
    {/* The registrar's account has its own place, "Where we pay". */}
    {(p.kind !== "registrar" || p.notes) && (
      <Field label="Account" hint="The email or login name used there. Never write a password here.">
        <Input name="notes" defaultValue={p.notes ?? ""} maxLength={200} autoComplete="off" />
      </Field>
    )}
  </FormDialog>
);

export const EditPay = ({ siteId, pay, compact }: { siteId: string; pay: NonNullable<Providers["pay"]>; compact?: boolean }) => (
  <FormDialog label={compact ? "Edit where we pay" : "Edit"} icon={<Pencil />} compact={compact} title="Where we pay" description="Where this domain is renewed. The alerts carry the company and the link." action={saveWhereWePayAction.bind(null, siteId)} submit="Save" done="Saved.">
    <Field label="Company and account" hint="For example: Hostinger – client account"><Input name="at" defaultValue={pay.at ?? ""} maxLength={120} autoComplete="off" /></Field>
    <Field label="Login email or username" hint="Never the password."><Input name="login" defaultValue={pay.login ?? ""} maxLength={200} autoComplete="off" /></Field>
    <Field label="Renewal link"><Input name="url" type="url" placeholder="https://" defaultValue={pay.url ?? ""} maxLength={2000} autoComplete="off" /></Field>
    <Field label="Notes" hint="Nothing secret: no passwords, codes or card numbers."><Textarea name="notes" rows={3} defaultValue={pay.notes ?? ""} maxLength={1000} /></Field>
  </FormDialog>
);

/** A value that says on hover, focus or tap if we found it or someone wrote it. */
export const Sourced = ({ source, detail, children }: { source: "auto" | "manual"; detail?: string | null; children: ReactNode }) => (
  <Tooltip tap content={<><span className="block font-medium text-fg">{source === "manual" ? "Manual: entered by hand" : "Auto: we found it"}</span>{detail}</>}>
    <button type="button" className="rounded-control text-start wrap-anywhere text-fg underline decoration-hint decoration-dotted underline-offset-4">{children}</button>
  </Tooltip>
);

/** A provider with its link, or what to say when nobody knows it. */
export function ProviderValue({ provider: p, hidden }: { provider: ProviderItem; /** The real host is behind a proxy. */ hidden?: boolean }) {
  if (!p.name) return <span className="text-hint">Not known yet</span>;
  const detail = [p.source === "manual" && p.detected && p.detected !== p.name && `We found: ${p.detected}`, p.raw && p.raw !== p.name && p.raw, hidden && "The real host is hidden behind it"].filter(Boolean).join(". ");
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2">
      <Sourced source={p.source ?? "auto"} detail={detail}>{p.name}</Sourced>
      {p.url && <Company icon name={p.name} url={p.url} />}
    </span>
  );
}
