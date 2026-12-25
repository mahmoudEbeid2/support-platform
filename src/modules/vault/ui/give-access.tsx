import { Pencil, Users } from "lucide-react";
import { FormDialog } from "@/ui/form";
import { PickList } from "@/ui/pick-list";
import { setAccessAction } from "../actions";
import type { Given, ItemRef } from "../items";
import type { accessOptions } from "../service";

type Options = Awaited<ReturnType<typeof accessOptions>>;

/** The names, the Owners last: they always can. */
export function whoSees(given: Given[], { people }: Options) {
  const owners = people.filter((p) => p.isOwner);
  return [
    ...given.flatMap((g) => (g.team ? [`${g.team} (team)`] : [])),
    ...given.flatMap((g) => (g.user && !owners.some((o) => o.id === g.userId) ? [g.user] : [])),
    owners.length === 1 ? `${owners[0]!.name} (Owner)` : "All Owners",
  ];
}

/** `word`: a button with a word on it instead of the pencil. */
export const GiveAccess = ({ item, given, options: { people, teams }, word }: { item: ItemRef; given: Given[]; options: Options; word?: string }) => (
  <FormDialog label={word ?? "Change"} icon={word ? <Users /> : <Pencil />} compact={!word} title="Who can see the password" description="Owners always can. Others also need a role that may see passwords." action={setAccessAction.bind(null, item)} submit="Save" done="Saved.">
    <PickList name="person" items={people.filter((p) => !p.isOwner).map((p) => ({ id: p.id, name: p.name, hint: p.role }))} chosen={given.flatMap((g) => g.userId ?? [])} search="Name or role" none={{ chosen: "Nobody is chosen.", found: "Nobody matches." }} className="max-h-52" />
    {teams.length > 0 && (
      <fieldset className="space-y-2">
        <legend className="type-label mb-2 text-fg-2">Teams</legend>
        {teams.map((t) => <label key={t.id} className="flex items-center gap-2 text-fg-2"><input type="checkbox" name="team" value={t.id} defaultChecked={given.some((g) => g.teamId === t.id)} /> {t.name}</label>)}
      </fieldset>
    )}
  </FormDialog>
);
