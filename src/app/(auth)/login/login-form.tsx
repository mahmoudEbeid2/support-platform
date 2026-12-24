"use client";

import Link from "next/link";
import { useState } from "react";
import { passwordLoginAction, requestMagicAction } from "@/core/auth/actions";
import { ActionForm } from "@/ui/form";
import { Field, Input, textLink } from "@/ui/kit";
import { PasswordField } from "@/ui/password-field";
import { Segmented } from "@/ui/segmented";

/** `email`: we can send emails, so there are links to sign in with and to choose a new password. */
export function LoginForm({ next, email }: { next: string; email: boolean }) {
  const [way, setWay] = useState<"password" | "link">("password");
  const link = email && way === "link";
  return (
    <div className="space-y-4">
      {email && <Segmented label="How to sign in" value={way} onChange={setWay} options={[{ value: "password", label: "Password" }, { value: "link", label: "Email link" }]} />}
      <ActionForm
        stacked about={way} action={link ? requestMagicAction : passwordLoginAction}
        submit={link ? "Email me a link" : "Sign in"} pendingLabel={link ? "Sending…" : "Signing in…"}
      >
        <input type="hidden" name="next" value={next} />
        <Field label="Email"><Input name="email" type="email" autoComplete="username" autoFocus required /></Field>
        {link ? <p className="type-hint text-hint">We email you a link that works once, for 15 minutes.</p> : (
          <>
            <PasswordField
              label="Password" name="password" autoComplete="current-password" required
              action={email && <Link href="/forgot" className={`type-hint ${textLink}`}>Forgot password?</Link>}
            />
            <label className="flex items-center gap-2 text-fg-2"><input type="checkbox" name="remember" /> Keep me signed in on this device</label>
          </>
        )}
      </ActionForm>
    </div>
  );
}
