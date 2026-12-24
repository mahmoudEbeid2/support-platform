import { ExternalLink } from "lucide-react";
import { textLink } from "@/ui/kit";

/** A company, with a link when we have one. Without a name, the address of the link. With `icon`, only the arrow: the name is next to it. */
export const Company = ({ name, url, icon }: { name: string | null; url: string | null; icon?: boolean }) =>
  url ? (
    <a href={url} target="_blank" rel="noreferrer" className={`${textLink} wrap-anywhere`}>
      {icon ? <><ExternalLink size={14} aria-hidden /><span className="sr-only">Open {name}</span></> : (name ?? new URL(url).hostname)}
    </a>
  ) : <span className="wrap-anywhere text-fg-2">{name}</span>;
