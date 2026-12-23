"use client";

import { useState, useTransition } from "react";
import type { FormState } from "@/core/actions";
import { importAction, previewImportAction, type PreviewRow } from "@/core/sites/actions";
import { Badge, Button, Card, Field, Input, Notice, Table } from "@/ui/kit";

const tone = { new: "good", duplicate: "neutral", invalid: "bad" } as const;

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
    <div className="space-y-5">
      <Card className="max-w-2xl">
        <Field label="CSV or JSON file" hint="Columns: name, url or domain, client, sitemap, notes, external_id. JSON can also have links.">
          <Input
            type="file" accept=".csv,.json,text/csv,application/json" className="py-1.5" disabled={pending}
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
      {pending && !rows && <p className="text-muted">Reading the file…</p>}
      {rows && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p>{count("new")} new, {count("duplicate")} already there, {count("invalid")} with a problem. Nothing is saved yet.</p>
            <Button onClick={run} disabled={pending || !count("new")}>{pending ? "Importing…" : `Import ${count("new")} new`}</Button>
          </div>
          <Table head={["#", "Domain", "Name", "Client", "Result"]}>
            {rows.map((r) => (
              <tr key={r.line}>
                <td className="text-muted">{r.line}</td>
                <td>{r.domain || "–"}</td>
                <td>{r.name || "–"}</td>
                <td>{r.client || "–"}</td>
                <td><Badge tone={tone[r.status]}>{r.status}</Badge>{r.message && <div className="mt-1 text-xs text-muted">{r.message}</div>}</td>
              </tr>
            ))}
          </Table>
        </>
      )}
    </div>
  );
}
