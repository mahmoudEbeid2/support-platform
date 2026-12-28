"use client";

import { Trash2 } from "lucide-react";
import { deleteSiteAction } from "@/core/sites/actions";
import type { DeletionPreview } from "@/core/sites/deletion/service";
import { Dialog } from "@/ui/dialog";
import { ActionForm } from "@/ui/form";
import { Button, Field, Input } from "@/ui/kit";
import { PasswordField } from "@/ui/password-field";
import { Counts } from "../../deleted/counts";

/** Says exactly what goes and what stays, and asks for the domain and the password. */
export function DeleteSite({ siteId, domain, preview }: { siteId: string; domain: string; preview: DeletionPreview }) {
  return (
    <Dialog title={`Delete ${domain} permanently?`} description="This can't be undone from the app." className="max-w-lg" trigger={<Button variant="danger"><Trash2 /> Delete permanently</Button>}>
      <div className="space-y-4">
        <section>
          <h3 className="type-label mb-2 text-bad-text">What is deleted</h3>
          <Counts items={[...Object.entries(preview.counts), ["Smaller records that belong to these, the site and its icon", preview.other]]} />
        </section>
        <section>
          <h3 className="type-label mb-2">What stays</h3>
          <Counts items={preview.stays.map((s) => [s.text, s.count])} />
          <p className="type-hint mt-2 text-muted">The activity log stays too. A backup of the database and a file with the data of this site are saved on the server first.</p>
        </section>
        <ActionForm action={deleteSiteAction.bind(null, siteId)} submit="Delete permanently" pendingLabel="Starting…" variant="danger">
          <Field label={`Type ${domain} to confirm`}><Input name="domain" required autoComplete="off" autoCapitalize="none" spellCheck={false} /></Field>
          <PasswordField label="Your password" name="password" required autoComplete="current-password" />
        </ActionForm>
      </div>
    </Dialog>
  );
}
