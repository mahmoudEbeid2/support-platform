"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { cn } from "./cn";

type Names = Record<string, string>;
const Context = createContext<{ names: Names; setNames: (update: (names: Names) => Names) => void }>({ names: {}, setNames: () => {} });

export function CrumbProvider({ children }: { children: ReactNode }) {
  const [names, setNames] = useState<Names>({});
  return <Context value={{ names, setNames }}>{children}</Context>;
}

/** A page calls its address by name: `/sites/<id>` is "Example shop". */
export function Crumb({ href, name }: { href: string; name: string }) {
  const { setNames } = useContext(Context);
  useEffect(() => setNames((n) => (n[href] === name ? n : { ...n, [href]: name })), [setNames, href, name]);
  return null;
}

const WORDS: Names = { new: "Add", edit: "Edit", import: "Import", design: "Design system" };

/** The parts of the address that have a name. On a phone only the last one. */
export function Breadcrumb({ pages }: { pages: { href: string; label: string }[] }) {
  const { names } = useContext(Context);
  const parts = usePathname().split("/").slice(1);
  const crumbs = parts.flatMap((part, i) => {
    const href = `/${parts.slice(0, i + 1).join("/")}`;
    const label = pages.find((p) => p.href === href)?.label ?? names[href] ?? WORDS[part];
    return label ? [{ href, label }] : [];
  });
  return (
    <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
      <ol className="flex items-center gap-1.5">
        {crumbs.map((c, i) => {
          const last = i === crumbs.length - 1;
          return (
            <li key={c.href} className={cn("flex min-w-0 items-center gap-1.5", !last && "shrink-0 max-sm:hidden")}>
              {i > 0 && <ChevronRight size={14} aria-hidden className="shrink-0 text-hint max-sm:hidden rtl:rotate-180" />}
              {last ? <span aria-current="page" className="type-label truncate">{c.label}</span> : <Link href={c.href} className="type-label text-muted hover:text-fg">{c.label}</Link>}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
