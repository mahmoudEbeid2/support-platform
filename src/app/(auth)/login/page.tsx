import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { safeNext } from "@/core/auth/safe-next";
import { getSignedIn } from "@/core/auth/session";
import { emailConfigured } from "@/core/settings/sending";
import { Notice } from "@/ui/kit";
import { AuthTitle } from "../title";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const { next, reset } = await searchParams;
  if (await getSignedIn()) redirect(safeNext(next));
  return (
    <>
      <AuthTitle title="Welcome back">Sign in to your team&apos;s workspace.</AuthTitle>
      {reset && <Notice tone="ok">Your password was changed. Sign in with the new one.</Notice>}
      <LoginForm next={safeNext(next)} email={await emailConfigured()} />
      <p className="type-hint border-t border-line pt-4 text-center text-hint">Invite only. Ask an admin for access.</p>
    </>
  );
}
