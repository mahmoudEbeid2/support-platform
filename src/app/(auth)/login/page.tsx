import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { safeNext } from "@/core/auth/safe-next";
import { getUser } from "@/core/auth/session";
import { emailConfigured } from "@/core/notifications/email/config";
import { Notice } from "@/ui/kit";
import { AuthTitle } from "../title";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const { next, reset } = await searchParams;
  if (await getUser()) redirect(safeNext(next));
  return (
    <>
      <AuthTitle title="Welcome back">Sign in to your team&apos;s workspace.</AuthTitle>
      {reset && <Notice tone="ok">Your password was changed. Sign in with the new one.</Notice>}
      <LoginForm next={safeNext(next)} email={emailConfigured()} />
      <p className="type-hint border-t border-line pt-4 text-center text-hint">Invite only. Ask an admin for access.</p>
    </>
  );
}
