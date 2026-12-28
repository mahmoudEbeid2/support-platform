"use client";

import { useState } from "react";
import { renameSiteAction, setSitePeopleAction } from "@/core/sites/actions";
import { SettingsForm } from "@/ui/form";
import { Card, Field, Input } from "@/ui/kit";
import { PeopleEditor, type SitePerson } from "../../people-editor";

/** The name everything uses: lists, chat, tickets, emails. The title of the page stays under it. */
export const SiteNameCard = ({ siteId, name, title }: { siteId: string; name: string; title: string | null }) => (
  <Card title="Name" hint="Short, as you call it. The lists, the chat, tickets and emails use it.">
    <SettingsForm action={renameSiteAction.bind(null, siteId)} submit="Save name" variant="secondary">
      <Field label="Display name" hint={title && title !== name ? `The title of its page: ${title}` : undefined} className="max-w-md"><Input name="name" defaultValue={name} maxLength={120} required /></Field>
    </SettingsForm>
  </Card>
);

export function SitePeopleCard({ siteId, access: saved, people }: { siteId: string; access: SitePerson[]; people: { id: string; name: string; email: string }[] }) {
  const [access, setAccess] = useState(saved);
  return (
    <Card id="people" title="People" hint="Who looks after what. Alerts and new tickets of this site go to them.">
      <SettingsForm action={setSitePeopleAction.bind(null, siteId)} submit="Save people" variant="secondary">
        <input type="hidden" name="access" value={JSON.stringify(access)} />
        <PeopleEditor access={access} onChange={setAccess} people={people} />
      </SettingsForm>
    </Card>
  );
}
