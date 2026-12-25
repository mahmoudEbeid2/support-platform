"use client";

import type { ReactNode } from "react";
import { Dialog } from "@/ui/dialog";
import { ActionForm } from "@/ui/form";
import { Field, Select } from "@/ui/kit";
import { toast } from "@/ui/toast";
import { useState } from "react";
import { chooseAccountAction } from "../actions";
import { ROLE_LABELS, type SiteRole } from "../constants";

export interface Choice { id: string; name: string; provider: string }

/** Which account a site uses for something. The ones at the right company come first. */
export function ChooseAccount({ trigger, site, role, current, likely, others, open: controlled, onOpenChange }: {
  trigger?: ReactNode;
  site: { id: string; name: string };
  role: SiteRole;
  current: string | null;
  likely: Choice[];
  others: Choice[];
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [own, setOwn] = useState(false);
  const [open, setOpen] = [controlled ?? own, onOpenChange ?? setOwn];
  const options = (list: Choice[]) => list.map((a) => <option key={a.id} value={a.id}>{a.name}{a.provider && ` (${a.provider})`}</option>);
  return (
    <Dialog open={open} onOpenChange={setOpen} trigger={trigger} title={`${ROLE_LABELS[role]} of ${site.name}`} description="Which account is it in?">
      <ActionForm action={chooseAccountAction.bind(null, site.id, role)} submit="Save" onDone={(message) => { setOpen(false); toast.success(message); }}>
        <Field label="Account">
          <Select name="accountId" defaultValue={current ?? likely[0]?.id ?? ""}>
            <option value="">None</option>
            {likely.length > 0 && <optgroup label="At this company">{options(likely)}</optgroup>}
            {others.length > 0 && <optgroup label={likely.length ? "Others" : "All accounts"}>{options(others)}</optgroup>}
          </Select>
        </Field>
      </ActionForm>
    </Dialog>
  );
}
