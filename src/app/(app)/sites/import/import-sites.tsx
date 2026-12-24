"use client";

import { CirclePlus, CircleX, Copy } from "lucide-react";
import { useState, useTransition } from "react";
import type { FormState } from "@/core/actions";
import { importAction, previewImportAction, type PreviewRow } from "@/core/sites/actions";
import { Badge, Button, Card, Field, Input, Notice, Numbers, Skeleton, Table } from "@/ui/kit";

const LOOK = {
  new: { label: "New", tone: "ok", icon: CirclePlus },
  duplicate: { label: "Already there", tone: "neutral", icon: Copy },
  invalid: { label: "Problem", tone: "bad", icon: CircleX },
} as const;

export function ImportSites() {
  const [file, setFile] = useState("");
  const [rows, setRows] = useState<PreviewRow[] | null>(null);
  const [state, setState] = useState<FormState>(null);
  const [pending, start] = useTransition();
  const count = (s: PreviewRow["status"]) => rows?.filter((r) => r.status === s).length ?? 0;

  const preview = (text: string) =>
    start(async () => {
      const r = await previewImportAction(text);
      start(() => {
        setState("error" in r ? { error: r.error } : null);
        setRows("error" in r ? null : r.rows);
      });
    });
  const run = () =>
    start(async () => {
      const r = await importAction(file);
      start(() => {
        setState(r);
        if (r?.ok) setRows(null);
      });
    });

  return (
    <div className="space-y-4">
      <Card className="max-w-2xl">
        <Field label="CSV or JSON file" hint="Columns: name, url or domain, client, sitemap, notes, external_id. JSON can also have links.">
          <Input
            type="file" accept=".csv,.json,text/csv,application/json" disabled={pending}
            onChange={async (e) => {
              const text = (await e.target.files?.[0]?.text()) ?? "";
              setFile(text);
              setState(null);
              setRows(null);
              if (text) preview(text);
            }}
          />
        </Field>
      </Card>
      {state?.error && <Notice tone="error">{state.error}</Notice>}
      {state?.ok && <Notice tone="ok">{state.ok}</Notice>}
      {pending && !rows && <Skeleton className="h-48 rounded-card" />}
      {rows && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p><Numbers>{`${count("new")} new, ${count("duplicate")} already there, ${count("invalid")} with a problem. Nothing is saved yet.`}</Numbers></p>
            <Button onClick={run} disabled={pending || !count("new")}>{pending ? "Importing…" : `Import ${count("new")} new`}</Button>
          </div>
          <Table head={[{ label: "Line", className: "max-sm:hidden" }, "Domain", { label: "Name", className: "max-md:hidden" }, { label: "Client", className: "max-md:hidden" }, "Result"]}>
            {rows.map((r) => (
              <tr key={r.line}>
                <td className="num text-muted max-sm:hidden">{r.line}</td>
                <td className="type-label min-w-42 wrap-anywhere">{r.domain || "–"}</td>
                <td className="max-md:hidden">{r.name || "–"}</td>
                <td className="max-md:hidden">{r.client || "–"}</td>
                <td><Badge tone={LOOK[r.status].tone} icon={LOOK[r.status].icon}>{LOOK[r.status].label}</Badge>{r.message && <div className="type-hint mt-1 text-muted">{r.message}</div>}</td>
              </tr>
            ))}
          </Table>
        </>
      )}
    </div>
  );
}
