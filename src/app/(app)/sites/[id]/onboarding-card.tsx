"use client";

import { Circle, CircleCheck, CircleX, LoaderCircle, type LucideIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { hideOnboardingAction, retryPartAction } from "@/core/sites/actions";
import { ONBOARD_PARTS, type PartState } from "@/core/sites/onboarding/parts";
import type { OnboardingView } from "@/core/sites/onboarding/service";
import { ActionButton } from "@/ui/form";
import { Card } from "@/ui/kit";
import { useLive } from "@/ui/live-feed";

const LOOK: Record<PartState["status"], { icon: LucideIcon; color: string; word: string }> = {
  waiting: { icon: Circle, color: "text-hint", word: "Waiting" },
  running: { icon: LoaderCircle, color: "text-muted animate-spin motion-reduce:animate-none", word: "Running" },
  done: { icon: CircleCheck, color: "text-ok-text", word: "Done" },
  failed: { icon: CircleX, color: "text-bad-text", word: "Failed" },
};

/** What we are getting for a new site, live. It leaves when everything is there. */
export function OnboardingCard({ siteId, view: { parts, running, canRetry } }: { siteId: string; view: OnboardingView }) {
  const failed = parts.filter((p) => p.status === "failed").length;
  return (
    <Card
      title={running ? "Getting this site's data" : "Some data of this site is missing"}
      hint={running ? "You can leave this page. We tell you when it is ready." : `${parts.length - failed} of ${parts.length} worked. The normal checks go on either way.`}
      actions={!running && canRetry && <ActionButton variant="ghost" action={hideOnboardingAction.bind(null, siteId)} done="Hidden.">Hide</ActionButton>}
    >
      <ul className="grid gap-x-6 gap-y-3 sm:grid-cols-2 xl:grid-cols-3" aria-live="polite">
        {parts.map((p) => {
          const { icon: Icon, color, word } = LOOK[p.status];
          return (
            <li key={p.key} className="flex items-start gap-2">
              <Icon size={18} aria-hidden className={`mt-0.5 shrink-0 ${color}`} />
              <div className="min-w-0 space-y-1">
                <p className={p.status === "waiting" ? "text-muted" : "text-fg"}>{ONBOARD_PARTS[p.key].label}<span className="sr-only">: {word}</span></p>
                {p.status === "failed" && <p className="type-hint wrap-anywhere text-muted first-letter:uppercase">{p.error}</p>}
                {p.status === "failed" && canRetry && <ActionButton action={retryPartAction.bind(null, siteId, p.key)} done="Trying again.">Try again</ActionButton>}
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** Also when the card isn't there: someone else can start it, and the last step takes it away. */
export function LiveOnboarding({ siteId }: { siteId: string }) {
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  useLive<{ siteId: string }>("onboarding", (s) => {
    if (s.siteId !== siteId) return;
    // Several parts start and end together.
    clearTimeout(timer.current);
    timer.current = setTimeout(() => router.refresh(), 300);
  });
  return null;
}
