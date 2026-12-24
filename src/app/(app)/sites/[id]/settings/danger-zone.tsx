"use client";

import { Archive, ArchiveRestore, Pause, Play } from "lucide-react";
import type { ReactNode } from "react";
import { setSiteArchivedAction, setSiteStatusAction } from "@/core/sites/actions";
import { ActionButton } from "@/ui/form";
import { ASK } from "../site-menu";

const Row = ({ title, hint, children }: { title: string; hint: string; children: ReactNode }) => (
  <li className="flex flex-wrap items-center justify-between gap-3 py-4 first:pt-0 last:pb-0">
    <div className="min-w-0"><p className="type-label">{title}</p><p className="type-hint text-muted">{hint}</p></div>
    {children}
  </li>
);

export function DangerZone({ siteId, status, archived, canWrite, canArchive }: { siteId: string; status: "active" | "paused"; archived: boolean; canWrite: boolean; canArchive: boolean }) {
  const pausable = canWrite && !archived;
  if (!pausable && !canArchive) return null;
  return (
    <section className="rounded-card border border-bad-border bg-bad-bg p-4">
      <h2 className="type-heading mb-4 text-bad-text">Danger zone</h2>
      <ul className="divide-y divide-bad-border">
        {pausable && (status === "active" ? (
          <Row title="Pause this site" hint="Paused sites don't alert about uptime, speed or content, and don't lower the health score.">
            <ActionButton action={() => setSiteStatusAction(siteId, "paused")} done="Paused. Nobody is alerted until you resume it." title={ASK.pause.title} confirm={ASK.pause.text}><Pause /> Pause</ActionButton>
          </Row>
        ) : (
          <Row title="This site is paused" hint="Its checks go on, but only expiry dates, the domain and the certificate alert.">
            <ActionButton action={() => setSiteStatusAction(siteId, "active")} done="Resumed. It alerts again."><Play /> Resume</ActionButton>
          </Row>
        ))}
        {canArchive && (archived ? (
          <Row title="This site is archived" hint="It isn't checked, and it isn't in the lists.">
            <ActionButton action={() => setSiteArchivedAction(siteId, false)} done="Restored."><ArchiveRestore /> Restore</ActionButton>
          </Row>
        ) : (
          <Row title="Archive this site" hint="For sites we don't look after any more. The history stays, and you can restore it.">
            <ActionButton variant="danger" action={() => setSiteArchivedAction(siteId, true)} done="Archived." title={ASK.archive.title} confirm={ASK.archive.text}><Archive /> Archive</ActionButton>
          </Row>
        ))}
      </ul>
    </section>
  );
}
