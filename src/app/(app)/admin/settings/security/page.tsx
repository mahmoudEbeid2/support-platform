import type { Metadata } from "next";
import { forbidden } from "next/navigation";
import { requireUser } from "@/core/auth/session";
import { db } from "@/core/db/client";
import type { TwoFactorFor } from "@/core/manifest";
import { vaultProblem } from "@/core/secrets/crypto";
import { saveTwoFactorForAction } from "@/core/settings/actions";
import { getCoreSettings } from "@/core/settings/service";
import { SettingsForm } from "@/ui/form";
import { Card, Notice } from "@/ui/kit";
import { SettingsFrame } from "../settings-frame";

export const metadata: Metadata = { title: "Security" };

const CHOICES: { value: TwoFactorFor; label: string; hint: string }[] = [
  { value: "none", label: "None", hint: "Everyone decides for themselves, under Your account." },
  { value: "vault", label: "People who can open passwords", hint: "Whoever may see saved passwords or 2FA codes." },
  { value: "everyone", label: "Everyone", hint: "Clients too." },
];

export default async function SecurityPage() {
  const user = await requireUser();
  if (!user.isOwner) forbidden();
  const [{ twoFactorFor }, problem] = [await getCoreSettings(db, user.workspace.id), vaultProblem()];
  return (
    <SettingsFrame user={user} here="/admin/settings/security" title="Security" sub="How people sign in. Only Owners see this page.">
      <Card title="Two-factor sign-in" hint="A code from the phone, besides the password">
        {problem && <div className="mb-4"><Notice tone="warn">Nobody can set up 2FA yet: VAULT_KEY is missing on the server.</Notice></div>}
        <SettingsForm action={saveTwoFactorForAction} submit="Save">
          <fieldset className="space-y-1">
            <legend className="type-label mb-2 text-fg-2">Require two-factor sign-in for</legend>
            {CHOICES.map((c) => (
              <label key={c.value} className="flex cursor-pointer items-start gap-3 rounded-control border border-transparent p-3 hover:bg-surface-3 has-checked:border-brand has-checked:bg-surface-2 has-focus-visible:outline-2">
                <input type="radio" name="twoFactorFor" value={c.value} defaultChecked={twoFactorFor === c.value} className="mt-0.5 size-4 accent-brand" />
                <span><span className="type-label block">{c.label}</span><span className="type-hint text-hint">{c.hint}</span></span>
              </label>
            ))}
          </fieldset>
          <p className="type-hint text-hint">Whoever needs it and doesn&apos;t have it sets it up on the next page they open. Whoever has it already keeps it until they turn it off.</p>
        </SettingsForm>
      </Card>
    </SettingsFrame>
  );
}
