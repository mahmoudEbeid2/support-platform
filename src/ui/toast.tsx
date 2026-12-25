"use client";

import { CircleAlert, CircleCheck, TriangleAlert } from "lucide-react";
import { Toaster as Sonner } from "sonner";
import { tones } from "./kit";

export { toast } from "sonner";

export const Toaster = () => (
  <Sonner
    theme="dark"
    position="bottom-right"
    // Its own font otherwise.
    style={{ fontFamily: "inherit" }}
    icons={{ success: <CircleCheck size={16} />, error: <CircleAlert size={16} />, warning: <TriangleAlert size={16} /> }}
    toastOptions={{
      unstyled: true,
      classNames: {
        toast: "type-body flex w-full items-start gap-2 rounded-control border px-3 py-2",
        content: "min-w-0 flex-1",
        icon: "mt-0.5 shrink-0",
        title: "font-medium",
        description: "text-fg-2",
        default: tones.neutral, success: tones.ok, error: tones.bad, warning: tones.warn, info: tones.neutral,
      },
    }}
  />
);
