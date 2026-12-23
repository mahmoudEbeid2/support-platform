import type { Metadata } from "next";
import { magicLoginAction } from "@/core/auth/actions";
import { ActionButton } from "@/ui/form";

export const metadata: Metadata = { title: "Sign in" };

// A click is needed on purpose: email scanners open links and would use it up.
export default async function MagicPage({ searchParams }: PageProps<"/magic">) {
  const { token } = await searchParams;
  return (
    <>
      <h1 className="text-xl font-semibold">Sign in</h1>
      <p className="text-muted">Press the button to finish signing in on this device.</p>
      <ActionButton variant="primary" action={magicLoginAction.bind(null, String(token ?? ""))}>Sign in</ActionButton>
    </>
  );
}
