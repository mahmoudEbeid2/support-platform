"use client";

import { useState } from "react";
import { saveRoleAction } from "@/core/permissions/actions";
import { cn } from "@/ui/cn";
import { SettingsForm } from "@/ui/form";
import { Card, Field, Input, Select } from "@/ui/kit";

export interface RoleFormProps {
  role?: { id: string; name: string; siteScope: "all" | "assigned"; permissions: string[] };
  readOnly?: boolean;
  groups: { name: string; permissions: { key: string; label: string; siteScoped: boolean; ownerOnly?: boolean; grantable: boolean }[] }[];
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
  const setAll = (keys: string[], on: boolean) => {
    const next = new Set(checked);
    for (const key of keys) {
      if (on) next.add(key);
      else next.delete(key);
    }
    setChecked(next);
  };
  const body = (
    <fieldset disabled={readOnly} className="min-w-0 space-y-4">
      <Card title="Role">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name"><Input name="name" defaultValue={role?.name} maxLength={60} required /></Field>
          <Field label="Sites" hint={scope === "all" ? "Sees every site." : "Sees only the sites chosen for each person, and those of their client."}>
            <Select name="siteScope" value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}>
              <option value="all">All sites</option>
              <option value="assigned">Assigned sites only</option>
            </Select>
          </Field>
        </div>
      </Card>
      {groups.map((g) => {
        const free = g.permissions.filter((p) => allowed(p) && p.grantable).map((p) => p.key);
        const on = g.permissions.filter((p) => allowed(p) && checked.has(p.key)).length;
        const every = free.length > 0 && free.every((k) => checked.has(k));
        return (
          <Card
            key={g.name}
            title={g.name}
            hint={<><span className="num">{on}</span> of <span className="num">{g.permissions.length}</span> chosen</>}
            actions={!readOnly && (
              <label className="type-label flex h-9 items-center gap-2 text-muted">
                <input
                  type="checkbox" checked={every} disabled={!free.length} onChange={() => setAll(free, !every)}
                  ref={(box) => {
                    if (box) box.indeterminate = !every && free.some((k) => checked.has(k));
                  }}
                />
                Select all<span className="sr-only"> in {g.name}</span>
              </label>
            )}
          >
            <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2 xl:grid-cols-3">
              {g.permissions.map((p) => (
                <label key={p.key} className={cn("-mx-2 flex items-start gap-3 rounded-control px-2 py-1.5", allowed(p) && p.grantable ? !readOnly && "hover:bg-surface-3" : "opacity-60")}>
                  <input
                    type="checkbox" name="permission" value={p.key} className="mt-1"
                    checked={checked.has(p.key) && allowed(p)} onChange={() => toggle(p.key)} disabled={!allowed(p) || !p.grantable}
                  />
                  <span>
                    {p.label}
                    {(!allowed(p) || !p.grantable) && <span className="type-hint block text-muted">{p.ownerOnly ? "Only Owners" : !allowed(p) ? "Needs access to all sites" : "You don't have this permission"}</span>}
                  </span>
                </label>
              ))}
            </div>
          </Card>
        );
      })}
    </fieldset>
  );
  if (readOnly) return body;
  return <SettingsForm action={saveRoleAction.bind(null, role?.id ?? null)} submit={role ? "Save role" : "Add role"} className="space-y-4">{body}</SettingsForm>;
}
