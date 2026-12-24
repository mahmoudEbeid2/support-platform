"use client";

import { Archive, ArchiveRestore, Ellipsis, FileSearch, Pause, Pencil, Play, Radar } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { runJobAction } from "@/core/jobs/actions";
import { rediscoverAction, setSiteArchivedAction, setSiteStatusAction } from "@/core/sites/actions";
import { ConfirmDialog } from "@/ui/dialog";
import { useAction } from "@/ui/form";
import { Button } from "@/ui/kit";
import { DropdownMenu } from "@/ui/menu";

/** What is asked before each of these. */
export const ASK = {
  pause: { title: "Pause this site?", text: "Its checks and new alerts stop until you resume it. The history stays.", confirm: "Pause", variant: "primary" },
  discover: { title: "Re-run discovery?", text: "We open the site again and look for its platform, sitemap, domain and certificate. Nothing is changed: you apply the findings from Edit.", confirm: "Re-run discovery", variant: "primary" },
  archive: { title: "Archive this site?", text: "Its checks stop and it leaves the lists. The history stays, and you can restore it.", confirm: "Archive", variant: "danger" },
} as const;

export function SiteMenu({ siteId, status, archived, canWrite, canArchive, canRun }: { siteId: string; status: "active" | "paused"; archived: boolean; canWrite: boolean; canArchive: boolean; canRun: boolean }) {
  const router = useRouter();
  const [pending, run] = useAction();
  const [asked, setAsked] = useState<keyof typeof ASK>("pause");
  const [open, setOpen] = useState(false);
  const ask = (what: keyof typeof ASK) => () => {
    setAsked(what);
    setOpen(true);
  };
  const go = {
    pause: () => run(() => setSiteStatusAction(siteId, "paused"), "Paused. Its checks stopped."),
    discover: () => run(() => rediscoverAction(siteId)),
    archive: () => run(() => setSiteArchivedAction(siteId, true), "Archived."),
  };
  const groups = [
    [
      ...(canWrite ? [{ label: "Edit details", icon: Pencil, onSelect: () => router.push(`/sites/${siteId}/edit`) }] : []),
      ...(canRun ? [{ label: "Check content and domain", icon: FileSearch, onSelect: () => run(() => runJobAction("monitoring.hourly", siteId), "Queued. It takes a few minutes.") }] : []),
      ...(canWrite && !archived ? [{ label: "Re-run discovery", icon: Radar, onSelect: ask("discover") }] : []),
    ],
    [
      ...(canWrite && !archived
        ? [status === "active" ? { label: "Pause", icon: Pause, onSelect: ask("pause") } : { label: "Resume", icon: Play, onSelect: () => run(() => setSiteStatusAction(siteId, "active"), "Resumed. The checks start again.") }]
        : []),
      ...(canArchive
        ? [archived ? { label: "Restore", icon: ArchiveRestore, onSelect: () => run(() => setSiteArchivedAction(siteId, false), "Restored.") } : { label: "Archive", icon: Archive, danger: true, onSelect: ask("archive") }]
        : []),
    ],
  ];
  if (!groups.flat().length) return null;
  const q = ASK[asked];
  return (
    <>
      <DropdownMenu trigger={<Button variant="secondary" size="icon" aria-label={pending ? "Working…" : "More actions"} disabled={pending}><Ellipsis /></Button>} groups={groups} />
      <ConfirmDialog open={open} onOpenChange={setOpen} title={q.title} confirm={q.confirm} variant={q.variant} onConfirm={go[asked]}>{q.text}</ConfirmDialog>
    </>
  );
}
