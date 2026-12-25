"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { Button } from "./kit";
import { toast } from "./toast";

/** `what` for screen readers and the toast: "Username". */
export function CopyButton({ text, what }: { text: string; what: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      variant="ghost" size="icon" aria-label={`Copy ${what.toLowerCase()}`} title={`Copy ${what.toLowerCase()}`} className="size-7"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          toast.error("Your browser didn't allow copying. Select it and copy it yourself.");
        }
      }}
    >
      {done ? <Check className="text-ok-text" /> : <Copy />}
    </Button>
  );
}
