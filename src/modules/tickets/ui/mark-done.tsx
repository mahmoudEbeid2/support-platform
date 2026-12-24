"use client";

import { useRouter, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";
import { updateTicketAction } from "@/modules/tickets/actions";
import { useAction } from "@/ui/form";
import { Button } from "@/ui/kit";

/** `askTime`: "?log=1" opens the entry that this ticket left in the work log. */
export function MarkDone({ number, askTime, children }: { number: number; askTime: boolean; children: ReactNode }) {
  const router = useRouter();
  const params = useSearchParams();
  const [pending, run] = useAction();
  return (
    <Button
      variant="secondary" disabled={pending}
      onClick={() => run(async () => {
        const result = await updateTicketAction(number, { status: "done" });
        if (result?.ok && askTime) {
          const next = new URLSearchParams(params);
          next.set("log", "1");
          router.replace(`?${next}`, { scroll: false });
        }
        return result;
      }, "Done.")}
    >
      {children}
    </Button>
  );
}
