import type { Metadata } from "next";
import Link from "next/link";
import { magicLoginAction } from "@/core/auth/actions";
import { ActionForm } from "@/ui/form";
import { textLink } from "@/ui/kit";

export const metadata: Metadata = { title: "Sign in" };

// A click is needed on purpose: email scanners open links and would use it up.
export default async function MagicPage({ searchParams }: PageProps<"/magic">) {
  const { token } = await searchParams;
  return (
    <>
      <h1 className="type-title">Sign in</h1>
      <p className="text-muted">Press the button to finish signing in on this device.</p>
      <ActionForm action={magicLoginAction.bind(null, String(token ?? ""))} submit="Sign in" pendingLabel="Signing in…" footer={<Link href="/login" className={textLink}>Other ways to sign in</Link>} />
    </>
  );
}
