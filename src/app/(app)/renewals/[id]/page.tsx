import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePage } from "@/core/auth/session";
import { UserError } from "@/core/errors";
import { isUuid } from "@/core/validation";
import { archiveRenewalAction, markRenewedAction } from "@/modules/monitoring/actions";
import { daysLeft } from "@/modules/monitoring/duration";
import { getRenewal, renewalOptions } from "@/modules/monitoring/renewals";
import { RENEWAL_LABELS } from "@/modules/monitoring/ui/labels";
import { RenewalForm } from "@/modules/monitoring/ui/renewal-form";
import { Crumb } from "@/ui/crumbs";
import { ActionButton, FormDialog } from "@/ui/form";
import { Field, Input, PageHeader } from "@/ui/kit";
import { DaysLeft } from "@/ui/status";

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
      <PageHeader title={renewal.name} sub={<span className="flex flex-wrap items-center gap-3">{RENEWAL_LABELS[renewal.kind]} <DaysLeft days={daysLeft(renewal.renewsAt, new Date())} /></span>}>
        <ActionButton variant="danger" action={archiveRenewalAction.bind(null, id)} confirm={`Remove ${renewal.name}? It leaves the list and its alerts stop. Its history stays.`}>Remove</ActionButton>
        <FormDialog label="Mark as renewed" title="Mark as renewed" description="The date moves forward and everyone gets a message." action={markRenewedAction.bind(null, id)} submit="Mark as renewed">
          <Field label="New renewal date"><Input name="date" type="date" required /></Field>
        </FormDialog>
      </PageHeader>
      <RenewalForm renewal={renewal} options={await renewalOptions(user)} />
    </>
  );
}
