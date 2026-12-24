import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePage } from "@/core/auth/session";
import { UserError } from "@/core/errors";
import { isUuid } from "@/core/validation";
import { archiveRenewalAction, markRenewedAction } from "@/modules/monitoring/actions";
import { getRenewal, renewalOptions } from "@/modules/monitoring/renewals";
import { RenewalForm } from "@/modules/monitoring/ui/renewal-form";
import { Crumb } from "@/ui/crumbs";
import { ActionButton, ActionForm } from "@/ui/form";
import { Card, Field, Input, PageHeader } from "@/ui/kit";

export const metadata: Metadata = { title: "Renewal" };

export default async function RenewalPage({ params }: PageProps<"/renewals/[id]">) {
  const user = await requirePage("monitoring.renewals.manage");
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const renewal = await getRenewal(user, id).catch((err) => {
    if (err instanceof UserError) notFound();
    throw err;
  });
  return (
    <>
      <Crumb href={`/renewals/${id}`} name={renewal.name} />
      <PageHeader title={renewal.name}>
        <ActionButton action={archiveRenewalAction.bind(null, id)} confirm={`Remove ${renewal.name}? It leaves the list and its alerts stop. Its history stays.`}>Remove</ActionButton>
      </PageHeader>
      <div className="space-y-5">
        <Card title="Mark as renewed">
          <ActionForm action={markRenewedAction.bind(null, id)} submit="Mark as renewed">
            <Field label="New renewal date" className="max-w-56"><Input name="date" type="date" required /></Field>
          </ActionForm>
        </Card>
        <RenewalForm renewal={renewal} options={await renewalOptions(user)} />
      </div>
    </>
  );
}
