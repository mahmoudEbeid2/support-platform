import type { Metadata } from "next";
import Link from "next/link";
import { magicLoginAction } from "@/core/auth/actions";
import { ActionForm } from "@/ui/form";
import { textLink } from "@/ui/kit";
import { AuthTitle } from "../title";

export const metadata: Metadata = { title: "Sign in" };

// A click is needed on purpose: email scanners open links and would use it up.
export default async function MagicPage({ searchParams }: PageProps<"/magic">) {
  const { token } = await searchParams;
  return (
    <>
      <AuthTitle title="Welcome back">Press the button to finish signing in on this device.</AuthTitle>
      <ActionForm stacked action={magicLoginAction.bind(null, String(token ?? ""))} submit="Sign in" pendingLabel="Signing in…" footer={<Link href="/login" className={textLink}>Other ways to sign in</Link>}>
        <label className="flex items-center gap-2 text-fg-2"><input type="checkbox" name="remember" /> Keep me signed in on this device</label>
      </ActionForm>
    </>
  );
}
