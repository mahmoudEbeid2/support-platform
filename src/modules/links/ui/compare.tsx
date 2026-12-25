"use client";

import { ArrowLeftRight, ExternalLink } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Dialog } from "@/ui/dialog";
import { Badge, Button, buttonStyle } from "@/ui/kit";
import { SelectMenu } from "@/ui/menu";
import type { LinkDetails } from "../service";
import { linkFile, versionLine } from "./parts";

type Version = LinkDetails["history"][number];

/** Two versions next to each other, with what was written and the pictures. */
export function Compare({ link, start, tz, trigger }: { link: LinkDetails; start: { left: string; right: string }; tz: string; trigger: ReactNode }) {
  const [[left, right], setSides] = useState([start.left, start.right]);
  const side = (id: string, set: (id: string) => void, label: string) => {
    const v = link.history.find((x) => x.id === id) ?? link.history[0]!;
    return <Side key={label} v={v} tz={tz} choose={<SelectMenu label={label} value={v.id} onValueChange={(to) => to && set(to)} options={link.history.map((h) => ({ value: h.id, label: `v${h.number}${h.isCurrent ? " (current)" : ""}` }))} />} />;
  };
  return (
    <Dialog title={`${link.name}: compare versions`} className="max-w-5xl" trigger={trigger} onOpenChange={() => setSides([start.left, start.right])}>
      <div className="mb-4 flex justify-center"><Button variant="ghost" onClick={() => setSides([right!, left!])}><ArrowLeftRight /> Swap sides</Button></div>
      <div className="grid gap-6 md:grid-cols-2">
        {side(left!, (id) => setSides([id, right!]), "Left version")}
        {side(right!, (id) => setSides([left!, id]), "Right version")}
      </div>
    </Dialog>
  );
}

const Picture = ({ id, label }: { id: string; label: string }) => (
  <figure className="space-y-1">
    <a href={linkFile(id)} target="_blank" rel="noreferrer" aria-label={`Open the picture: ${label}`} className="block overflow-hidden rounded-control border border-line-strong bg-surface-2 hover:border-brand">
      {/* eslint-disable-next-line @next/next/no-img-element -- behind the login */}
      <img src={linkFile(id)} alt="" className="max-h-96 w-full object-contain" />
    </a>
    <figcaption className="type-hint text-hint">{label}</figcaption>
  </figure>
);

const Side = ({ v, tz, choose }: { v: Version; tz: string; choose: ReactNode }) => (
  <section aria-label={`Version ${v.number}`} className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2">{choose}{v.isCurrent && <Badge tone="ok">Current</Badge>}</div>
      <a href={v.url} target="_blank" rel="noreferrer" className={buttonStyle({ variant: "secondary" })}>Open v{v.number} <ExternalLink aria-hidden /></a>
    </div>
    <p className="type-hint text-muted">{versionLine(v, tz)}</p>
    <p dir="auto" className="break-words whitespace-pre-line text-fg-2">{v.note || <span className="text-hint">Nothing was written about it.</span>}</p>
    {v.after ? <Picture id={v.after} label="After" /> : v.thumb && <Picture id={v.thumb} label="Preview" />}
    {v.before && <Picture id={v.before} label="Before" />}
    {!v.after && !v.before && !v.thumb && <p className="rounded-control border border-dashed border-line-strong px-4 py-8 text-center text-hint">No picture of this version. Open it to see it.</p>}
  </section>
);
