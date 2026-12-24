"use client";

import { Archive, ArchiveRestore, Ellipsis, FileSearch, Pause, Pencil, Play, Radar, Radio } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { runJobAction } from "@/core/jobs/actions";
import { rediscoverAction, setSiteArchivedAction, setSiteStatusAction } from "@/core/sites/actions";
import { LIFECYCLE_LABELS, STAGES, type Stage } from "@/core/sites/constants";
import { ConfirmDialog } from "@/ui/dialog";
import { useAction } from "@/ui/form";
import { Button } from "@/ui/kit";
import { DropdownMenu } from "@/ui/menu";
import { STATUSES } from "@/ui/status";
import { setSiteStageAction } from "./actions";

/** What is asked before each of these. */
export const ASK = {
  pause: { title: "Pause this site?", text: "Its checks go on, but nobody is alerted about uptime, speed or content until you resume it. Expiry dates still alert.", confirm: "Pause", variant: "primary" },
  live: { title: "Go live with this site?", text: "Alerts about uptime, speed and content start. The pages, products and DNS of this moment become what is normal for it.", confirm: "Go live", variant: "primary" },
  discover: { title: "Re-run discovery?", text: "We open the site again and look for its platform, sitemap, domain and certificate. Nothing is changed: you apply the findings from Edit.", confirm: "Re-run discovery", variant: "primary" },
  archive: { title: "Archive this site?", text: "Its checks stop and it leaves the lists. The history stays, and you can restore it.", confirm: "Archive", variant: "danger" },
} as const;

export function SiteMenu({ siteId, status, stage, archived, canWrite, canArchive, canRun }: { siteId: string; status: "active" | "paused"; stage: Stage; archived: boolean; canWrite: boolean; canArchive: boolean; canRun: boolean }) {
  const router = useRouter();
  const [pending, run] = useAction();
  const [asked, setAsked] = useState<keyof typeof ASK>("pause");
  const [open, setOpen] = useState(false);
  const ask = (what: keyof typeof ASK) => () => {
    setAsked(what);
    setOpen(true);
  };
  const go = {
    pause: () => run(() => setSiteStatusAction(siteId, "paused"), "Paused. Nobody is alerted until you resume it."),
    live: () => run(() => setSiteStageAction(siteId, "live"), "It is live. The alerts are on."),
    discover: () => run(() => rediscoverAction(siteId)),
    archive: () => run(() => setSiteArchivedAction(siteId, true), "Archived."),
  };
  const groups = [
    [
      ...(canWrite ? [{ label: "Edit details", icon: Pencil, onSelect: () => router.push(`/sites/${siteId}/edit`) }] : []),
      ...(canRun ? [{ label: "Check content and domain", icon: FileSearch, onSelect: () => run(() => runJobAction("monitoring.hourly", siteId), "Queued. It takes a few minutes.") }] : []),
      ...(canWrite && !archived ? [{ label: "Re-run discovery", icon: Radar, onSelect: ask("discover") }] : []),
    ],
    canWrite && !archived && status === "active"
      ? STAGES.filter((s) => s !== stage).reverse().map((s) => (s === "live" ? { label: "Go live", icon: Radio, onSelect: ask("live") } : { label: `Mark as ${LIFECYCLE_LABELS[s].toLowerCase()}`, icon: STATUSES[s].icon, onSelect: () => run(() => setSiteStageAction(siteId, s), "Saved. Only its expiry dates, domain and certificate alert now.") }))
      : [],
    [
      ...(canWrite && !archived
        ? [status === "active" ? { label: "Pause", icon: Pause, onSelect: ask("pause") } : { label: "Resume", icon: Play, onSelect: () => run(() => setSiteStatusAction(siteId, "active"), "Resumed. It alerts again.") }]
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
      <DropdownMenu trigger={<Button variant="secondary" size="icon" aria-label={pending ? "Working…" : "More actions"} disabled={pending}><Ellipsis /></Button>} groups={groups.filter((g) => g.length)} />
      <ConfirmDialog open={open} onOpenChange={setOpen} title={q.title} confirm={q.confirm} variant={q.variant} onConfirm={go[asked]}>{q.text}</ConfirmDialog>
    </>
  );
}
