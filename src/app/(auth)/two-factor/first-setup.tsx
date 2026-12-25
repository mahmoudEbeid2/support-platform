"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { LinkButton } from "@/ui/kit";
import { TwoFactorSetup } from "@/ui/two-factor";

/** `on` changes while the backup codes are still on the screen, so only its first value counts. */
export function FirstSetup({ on }: { on: boolean }) {
  const [already] = useState(on);
  const router = useRouter();
  return already ? <LinkButton href="/" className="w-full">2FA is on. Go on</LinkButton> : <TwoFactorSetup done="I saved them, go on" onDone={() => router.push("/")} />;
}
