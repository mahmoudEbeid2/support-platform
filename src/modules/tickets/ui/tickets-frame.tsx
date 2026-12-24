"use client";

import { Plus } from "lucide-react";
import { useRouter, useSearchParams, useSelectedLayoutSegment } from "next/navigation";
import type { ReactNode } from "react";
import type { NewTicketOptions, TicketRow } from "@/modules/tickets/service";
import { cn } from "@/ui/cn";
import { Button, Numbers } from "@/ui/kit";
import { NewTicketDialog } from "./new-ticket";
import { TicketList } from "./ticket-list";

/** The list next to the open ticket. A phone shows one of the two. */
export function TicketsFrame({ tickets, tz, options, children }: { tickets: TicketRow[]; tz: string; options: NewTicketOptions | null; children: ReactNode }) {
  const chosen = useSelectedLayoutSegment() !== null;
  const params = useSearchParams();
  const router = useRouter();
  const asked = params.get("new") !== null;
  const open = tickets.filter((t) => t.status !== "done");
  const mine = open.filter((t) => t.mine.turn).length;
  // "?new=1" opens the dialog, for the search and for links. Closing it goes back to the plain address.
  const setOpen = (on: boolean) => {
    const next = new URLSearchParams(params);
    next.delete("site");
    if (on) next.set("new", "1");
    else next.delete("new");
    router.replace(`?${next}`, { scroll: false });
  };
  return (
    <>
      <header className={cn("mb-6 flex flex-wrap items-start justify-between gap-3", chosen && "max-lg:hidden")}>
        <div>
          {/* The open ticket has the title of the page. */}
          {chosen ? <p className="type-title">Tickets</p> : <h1 className="type-title">Tickets</h1>}
          <p className="mt-1 text-muted"><Numbers>{`${open.length} open${mine ? ` · ${mine} waiting on you` : ""}`}</Numbers></p>
        </div>
        {options && <Button onClick={() => setOpen(true)}><Plus /> New ticket</Button>}
      </header>
      {options && <NewTicketDialog options={options} siteId={(asked && params.get("site")) || undefined} open={asked} onOpenChange={setOpen} />}
      <div className="grid items-start gap-6 lg:grid-cols-[21rem_minmax(0,1fr)] xl:grid-cols-[24rem_minmax(0,1fr)]">
        <div className={cn("min-w-0 lg:sticky lg:top-20 lg:-m-1 lg:max-h-[calc(100dvh-6rem)] lg:overflow-y-auto lg:p-1 lg:[scrollbar-width:thin]", chosen && "max-lg:hidden")}><TicketList tickets={tickets} tz={tz} /></div>
        <div className={cn("min-w-0", !chosen && "max-lg:hidden")}>{children}</div>
      </div>
    </>
  );
}
