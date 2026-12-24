"use client";

import { Download } from "lucide-react";
import { Button, Field, Input } from "@/ui/kit";
import { Popover } from "@/ui/menu";

/** Downloads the entries between two dates, for the report of a client. */
export function ExportWork({ siteId, today }: { siteId: string; today: string }) {
  return (
    <Popover label="Export" align="end" trigger={<Button variant="secondary"><Download /> Export</Button>}>
      {/* A plain form: the browser saves the answer as a file. */}
      <form method="get" action={`/api/sites/${siteId}/work-log`} className="space-y-3">
        <Field label="From"><Input name="from" type="date" defaultValue={`${today.slice(0, 8)}01`} max={today} required /></Field>
        <Field label="To"><Input name="to" type="date" defaultValue={today} max={today} required /></Field>
        <Button type="submit"><Download /> Download CSV</Button>
      </form>
    </Popover>
  );
}
