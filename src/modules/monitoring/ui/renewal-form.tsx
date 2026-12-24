import { saveRenewalAction } from "@/modules/monitoring/actions";
import { RENEWAL_KINDS, type getRenewal, type renewalOptions } from "@/modules/monitoring/renewals";
import { ActionForm } from "@/ui/form";
import { Card, Field, Input, Select, Textarea } from "@/ui/kit";
import { RENEWAL_LABELS } from "./labels";

type Options = Awaited<ReturnType<typeof renewalOptions>>;

export function RenewalForm({ renewal: r, options, siteId }: { renewal?: Awaited<ReturnType<typeof getRenewal>>; options: Options; siteId?: string }) {
  return (
    <Card title="Details" className="max-w-3xl">
      <ActionForm action={saveRenewalAction.bind(null, r?.id ?? null)} submit={r ? "Save changes" : "Add renewal"}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name"><Input name="name" defaultValue={r?.name} maxLength={120} required placeholder="e.g. Hosting at Example Host" /></Field>
          <Field label="Type">
            <Select name="kind" defaultValue={r?.kind ?? "hosting"}>{RENEWAL_KINDS.map((k) => <option key={k} value={k}>{RENEWAL_LABELS[k]}</option>)}</Select>
          </Field>
          <Field label="Renewal date" hint={r ? "To correct a mistake. After a real renewal, use Mark as renewed." : undefined}>
            <Input name="renewsAt" type="date" defaultValue={r?.renewsAt.toISOString().slice(0, 10)} required />
          </Field>
          <Field label="Site">
            <Select name="siteId" defaultValue={r?.siteId ?? siteId ?? ""} required={options.needsSite}>
              <option value="">No site</option>
              {options.sites.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.domain})</option>)}
            </Select>
          </Field>
          <Field label="Cost"><Input name="cost" className="num" inputMode="decimal" defaultValue={r?.cost ?? ""} placeholder="49.90" /></Field>
          <Field label="Currency"><Input name="currency" defaultValue={r?.currency ?? ""} maxLength={3} placeholder="USD" /></Field>
          {options.people.length > 0 && (
            <Field label="Owner" hint="Who takes care of it.">
              <Select name="ownerId" defaultValue={r?.ownerId ?? ""}>
                <option value="">Nobody</option>
                {options.people.map((p) => <option key={p.id} value={p.id}>{p.name || p.email}</option>)}
              </Select>
            </Field>
          )}
        </div>
        <Field label="Notes"><Textarea name="notes" defaultValue={r?.notes} /></Field>
      </ActionForm>
    </Card>
  );
}
