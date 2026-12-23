"use client";

import { useState } from "react";
import { saveRoleAction } from "@/core/permissions/actions";
import { ActionForm } from "@/ui/form";
import { Card, Field, Input, Select } from "@/ui/kit";

export interface RoleFormProps {
  role?: { id: string; name: string; siteScope: "all" | "assigned"; permissions: string[] };
  readOnly?: boolean;
  groups: { name: string; permissions: { key: string; label: string; siteScoped: boolean; grantable: boolean }[] }[];
}

export function RoleForm({ role, groups, readOnly }: RoleFormProps) {
  const [scope, setScope] = useState(role?.siteScope ?? "all");
  const [checked, setChecked] = useState(() => new Set(role?.permissions));
  const allowed = (p: { siteScoped: boolean }) => scope === "all" || p.siteScoped;
  const toggle = (key: string) => {
    const next = new Set(checked);
    if (!next.delete(key)) next.add(key);
    setChecked(next);
  };
  const body = (
    <fieldset disabled={readOnly} className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name"><Input name="name" defaultValue={role?.name} maxLength={60} required /></Field>
        <Field label="Sites">
          <Select name="siteScope" value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}>
            <option value="all">All sites</option>
            <option value="assigned">Assigned sites only</option>
          </Select>
        </Field>
      </div>
      {groups.map((g) => (
        <Card key={g.name} title={g.name}>
          <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
            {g.permissions.map((p) => (
              <label key={p.key} className={`flex items-start gap-2 ${allowed(p) && p.grantable ? "" : "opacity-50"}`}>
                <input
                  type="checkbox" name="permission" value={p.key} className="mt-0.5"
                  checked={checked.has(p.key) && allowed(p)} onChange={() => toggle(p.key)} disabled={!allowed(p) || !p.grantable}
                />
                <span>
                  {p.label}
                  <span className="block text-xs text-muted">{!allowed(p) ? "Needs access to all sites" : !p.grantable ? "You don't have this permission" : p.key}</span>
                </span>
              </label>
            ))}
          </div>
        </Card>
      ))}
    </fieldset>
  );
  if (readOnly) return body;
  return <ActionForm action={saveRoleAction.bind(null, role?.id ?? null)} submit={role ? "Save role" : "Add role"} className="space-y-5">{body}</ActionForm>;
}
