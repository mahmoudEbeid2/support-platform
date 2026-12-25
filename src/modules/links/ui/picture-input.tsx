"use client";

import { ImagePlus, LoaderCircle, X } from "lucide-react";
import { useRef, useState, type DragEvent } from "react";
import { MAX_FILE_MB } from "@/core/files/limits";
import { Button } from "@/ui/kit";
import { toast } from "@/ui/toast";
import type { FileRole } from "../constants";
import { linkFile } from "./parts";

/** One picture, uploaded at once. The form gets its id. */
export function PictureInput({ name, label, onBusy }: { name: Exclude<FileRole, "thumb">; label: string; onBusy: (busy: boolean) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [id, setId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const send = async (file: File | undefined) => {
    if (!file || busy) return;
    if (file.size > MAX_FILE_MB * 1024 * 1024) return void toast.error(`"${file.name}" is larger than ${MAX_FILE_MB} MB.`);
    const wait = (on: boolean) => { setBusy(on); onBusy(on); };
    wait(true);
    const res = await fetch(`/api/links/files?${new URLSearchParams({ role: name, name: file.name })}`, { method: "POST", body: file }).catch(() => null);
    const answer = (await res?.json().catch(() => null)) as { id?: string; error?: string } | null;
    wait(false);
    if (!answer?.id) return void toast.error(answer?.error ?? "The picture could not be uploaded. Try again.");
    setId(answer.id);
  };
  return (
    <div className="min-w-0 space-y-1" onDragOver={(e: DragEvent) => e.dataTransfer.types.includes("Files") && e.preventDefault()} onDrop={(e) => { e.preventDefault(); void send(e.dataTransfer.files[0]); }}>
      <p aria-hidden className="type-label text-fg-2">{label}</p>
      <input type="hidden" name={name} value={id ?? ""} />
      <input ref={input} type="file" hidden accept=".png,.jpg,.jpeg,.gif,.webp" aria-label={label} onChange={(e) => { void send(e.target.files?.[0]); e.target.value = ""; }} />
      {id ? (
        <div className="relative">
          {/* eslint-disable-next-line @next/next/no-img-element -- behind the login */}
          <img src={linkFile(id, true)} alt={label} className="h-24 w-full rounded-control border border-line-strong object-cover" />
          <Button variant="secondary" size="icon" className="absolute end-1 top-1 size-7" aria-label={`Remove: ${label}`} onClick={() => setId(null)}><X /></Button>
        </div>
      ) : <Button variant="secondary" className="w-full" disabled={busy} onClick={() => input.current?.click()} aria-label={`Choose: ${label}`}>{busy ? <><LoaderCircle className="animate-spin" /> Uploading…</> : <><ImagePlus /> Choose a picture</>}</Button>}
    </div>
  );
}
