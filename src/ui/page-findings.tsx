import { ExternalLink, SquarePen } from "lucide-react";
import type { ShownPage } from "@/core/pages/findings";
import { Numbers, textLink } from "./kit";

/** The pages a problem is about: what was found there, and the links to see and fix it. */
export const PageFindings = ({ pages }: { pages: ShownPage[] }) => (
  <ul className="divide-y divide-line">
    {pages.map((p, i) => (
      <li key={`${p.url}${i}`} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5 first:pt-0 last:pb-0">
        <div className="min-w-0 flex-1 basis-56">
          <p className="type-label wrap-anywhere text-fg" title={p.url}><bdi>{p.name}</bdi></p>
          {p.note && <p className="type-hint wrap-anywhere text-fg-2"><Numbers>{`${p.note[0]!.toUpperCase()}${p.note.slice(1)}`}</Numbers></p>}
        </div>
        <div className="type-hint flex flex-wrap gap-x-4 gap-y-1">
          <a href={p.open} target="_blank" rel="noreferrer" className={`${textLink} inline-flex items-center gap-1`}>Open page <ExternalLink size={12} aria-hidden /></a>
          {p.edit && <a href={p.edit} target="_blank" rel="noreferrer" className={`${textLink} inline-flex items-center gap-1`}>Edit in WordPress <SquarePen size={12} aria-hidden /></a>}
        </div>
      </li>
    ))}
  </ul>
);
