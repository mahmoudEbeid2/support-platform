"use client";

import { CircleCheck, CircleSlash, Search } from "lucide-react";
import Link from "next/link";
import { FilterBar, useFilters } from "@/ui/filters";
import { Avatar, Badge, Button, Empty, Table } from "@/ui/kit";
import { plain } from "@/ui/plain";

interface Member { id: string; userId: string; email: string; name: string; status: "active" | "disabled"; role: string; client: string | null }

const NONE = { q: "", role: "", status: "" };

export const MemberStatus = ({ status }: { status: Member["status"] }) =>
  status === "active" ? <Badge tone="ok" icon={CircleCheck}>Active</Badge> : <Badge tone="off" icon={CircleSlash}>Disabled</Badge>;

export function UsersTable({ members, me }: { members: Member[]; me: string }) {
  const { values: f, change } = useFilters(["q", "role", "status"]);
  const words = plain(f.q.trim());
  const shown = members.filter(
    (m) => (!words || plain(`${m.name} ${m.email} ${m.client ?? ""}`).includes(words)) && (!f.role || m.role === f.role) && (!f.status || m.status === f.status),
  );
  const filtered = !!(f.q || f.role || f.status);
  const roles = [...new Set(members.map((m) => m.role))].sort((a, b) => a.localeCompare(b));
  return (
    <div className="space-y-4">
      <FilterBar
        values={f}
        change={change}
        search="Name, email or client"
        onClear={filtered ? () => change(NONE) : undefined}
        menus={[
          { key: "role", label: "Role", all: "All roles", options: roles.map((r) => ({ value: r, label: r })) },
          { key: "status", label: "Status", all: "Any status", options: [{ value: "active", label: "Active" }, { value: "disabled", label: "Disabled" }] },
        ]}
      />
      {shown.length ? (
        <Table head={["User", "Role", { label: "Client", className: "max-md:hidden" }, { label: "Status", className: "max-sm:hidden" }]}>
          {shown.map((m) => (
            <tr key={m.id} className="relative">
              <td>
                <div className="flex items-center gap-3">
                  <Avatar name={m.name || m.email} />
                  <div className="min-w-0">
                    <Link href={`/admin/users/${m.id}`} className="type-label wrap-anywhere after:absolute after:inset-0">{m.name || m.email}</Link>
                    {m.userId === me && <span className="type-hint text-muted"> (you)</span>}
                    {m.name && <p className="type-hint wrap-anywhere text-muted">{m.email}</p>}
                  </div>
                </div>
              </td>
              <td><Badge>{m.role}</Badge>{m.status !== "active" && <div className="mt-1 sm:hidden"><MemberStatus status={m.status} /></div>}</td>
              <td className="text-fg-2 max-md:hidden">{m.client ?? "–"}</td>
              <td className="max-sm:hidden"><MemberStatus status={m.status} /></td>
            </tr>
          ))}
        </Table>
      ) : <Empty icon={Search} action={<Button variant="secondary" onClick={() => change(NONE)}>Clear the filters</Button>}>Nobody matches these filters.</Empty>}
    </div>
  );
}
