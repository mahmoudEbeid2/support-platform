"use client";

import { BookmarkPlus, ExternalLink } from "lucide-react";
import { Button } from "@/ui/kit";
import { detectSource, kindOf, nameFromAddress, sourceText } from "../source";
import { KIND_ICONS } from "./parts";

/** The links in a text that are from a place we know, such as Figma or Drive. */
export function knownLinks(text: string, max = 3): string[] {
  const urls = (text.match(/https?:\/\/[^\s<>"'`]+/g) ?? []).map((u) => u.replace(/[.,;:!?)\]}*_]+$/, ""));
  return [...new Set(urls)].filter((u) => { const s = detectSource(u); return s && s.key !== "web"; }).slice(0, max);
}

/** Of a link in a message. `onSave`: puts it with the links of the site. */
export function LinkCard({ url, onSave }: { url: string; onSave: (() => void) | null }) {
  const source = detectSource(url)!;
  const Icon = KIND_ICONS[kindOf(source, url)];
  const name = nameFromAddress(url);
  return (
    <div className="flex max-w-md flex-wrap items-center gap-x-3 gap-y-2 rounded-control border border-line-strong bg-surface-2 p-2">
      <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-control bg-surface-3 text-muted"><Icon size={18} /></span>
      <a href={url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 basis-40 rounded-control hover:underline">
        <span dir="auto" className="type-label flex items-center gap-1.5"><span className="truncate">{name || sourceText(source.key, source.meta)}</span> <ExternalLink size={14} aria-hidden className="shrink-0 text-muted" /></span>
        {name && <span className="type-hint block text-muted">{sourceText(source.key, source.meta)}</span>}
      </a>
      {onSave && <Button variant="ghost" onClick={onSave}><BookmarkPlus /> Save to site links</Button>}
    </div>
  );
}
