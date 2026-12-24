import { saveClientAction } from "@/core/clients/actions";
import { SettingsForm } from "@/ui/form";
import { Card, Field, Input, Textarea } from "@/ui/kit";

type Values = { id: string; name: string; slug: string; contactEmail: string | null; externalId: string | null; notes: string };

export function ClientForm({ client }: { client?: Values }) {
  return (
    <Card title="Details">
      <SettingsForm action={saveClientAction.bind(null, client?.id ?? null)} submit={client ? "Save changes" : "Add client"}>
        <Field label="Name"><Input name="name" defaultValue={client?.name} maxLength={120} required /></Field>
        <Field label="Slug" hint="Leave it empty to make one from the name."><Input name="slug" defaultValue={client?.slug} maxLength={60} /></Field>
        <Field label="Contact email"><Input name="contactEmail" type="email" defaultValue={client?.contactEmail ?? ""} /></Field>
        <Field label="External ID" hint="The number of this client in another system, if you have one."><Input name="externalId" defaultValue={client?.externalId ?? ""} /></Field>
        <Field label="Notes" hint="Only for people who manage clients."><Textarea name="notes" defaultValue={client?.notes} /></Field>
      </SettingsForm>
    </Card>
  );
}
