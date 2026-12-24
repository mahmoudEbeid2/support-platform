import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { ticketPath } from "@/modules/tickets/constants";
import { parseMarkdown, type Inline } from "@/modules/tickets/markdown";
import { textLink } from "@/ui/kit";

const show = (nodes: Inline[]): ReactNode => nodes.map((n, i) => <Fragment key={i}>{node(n)}</Fragment>);
function node(n: Inline): ReactNode {
  switch (n.t) {
    case "text": return n.text;
    case "code": return <code className="rounded-control bg-surface-3 px-1 font-mono text-[0.92em] wrap-anywhere">{n.text}</code>;
    case "bold": return <strong className="font-semibold text-fg">{show(n.inside)}</strong>;
    case "italic": return <em>{show(n.inside)}</em>;
    case "strike": return <s>{show(n.inside)}</s>;
    case "ticket": return <Link href={ticketPath(n.number)} prefetch={false} className={`${textLink} num`}>#{n.number}</Link>;
    case "mention": return <span className="font-medium text-brand">@{n.name}</span>;
    case "link": return n.href.startsWith("/")
      ? <Link href={n.href} prefetch={false} className={textLink}>{show(n.inside)}</Link>
      : <a href={n.href} target="_blank" rel="noopener noreferrer nofollow" className={`${textLink} wrap-anywhere`}>{show(n.inside)}</a>;
  }
}
const lines = (all: Inline[][]) => all.map((l, i) => <Fragment key={i}>{i > 0 && <br />}{show(l)}</Fragment>);

/** A message. `names` are the people who can be mentioned in it. Each part follows its own language, so Arabic starts on the right. */
export const Markdown = ({ text, names }: { text: string; names: string[] }) => (
  <div className="space-y-2 break-words text-fg-2">
    {parseMarkdown(text, names).map((b, i) => {
      switch (b.t) {
        case "p": return <p key={i} dir="auto">{lines(b.lines)}</p>;
        case "heading": return <p key={i} dir="auto" className="type-label pt-1 text-fg">{show(b.inside)}</p>;
        case "quote": return <blockquote key={i} dir="auto" className="border-s-2 border-line-strong ps-3 text-muted">{lines(b.lines)}</blockquote>;
        case "code": return <pre key={i} dir="ltr" className="overflow-x-auto rounded-control border border-line bg-surface-2 p-3 font-mono whitespace-pre">{b.text}</pre>;
        case "list": {
          const items = b.items.map((item, k) => <li key={k}>{show(item)}</li>);
          return b.ordered ? <ol key={i} dir="auto" start={b.start} className="list-decimal space-y-1 ps-6">{items}</ol> : <ul key={i} dir="auto" className="list-disc space-y-1 ps-6">{items}</ul>;
        }
      }
    })}
  </div>
);
