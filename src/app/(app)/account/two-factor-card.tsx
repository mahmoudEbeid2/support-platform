"use client";

import { ShieldCheck, ShieldOff } from "lucide-react";
import { useState, useTransition } from "react";
import { renewBackupCodesAction, turnOffTwoFactorAction } from "@/core/two-factor/actions";
import { withPassword } from "@/ui/confirm-password";
import { FormDialog } from "@/ui/form";
import { Badge, Button, Card, Field, Notice } from "@/ui/kit";
import { PasswordField } from "@/ui/password-field";
import { toast } from "@/ui/toast";
import { BackupCodes, CodeInput, TwoFactorSetup } from "@/ui/two-factor";

export function TwoFactorCard({ on, codesLeft, required, ready }: { on: boolean; codesLeft: number; required: boolean; ready: boolean }) {
  const [setup, setSetup] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [pending, run] = useTransition();
  const renew = () => run(async () => {
    const r: Awaited<ReturnType<typeof renewBackupCodesAction>> = (await withPassword(renewBackupCodesAction)) ?? {};
    if (r.codes) setCodes(r.codes);
    else if (r.error) toast.error(r.error);
  });
  return (
    <Card
      title={<span className="flex items-center gap-2">Two-factor sign-in {on ? <Badge tone="ok" icon={ShieldCheck}>On</Badge> : <Badge tone="off" icon={ShieldOff}>Off</Badge>}</span>}
      hint={required ? "This workspace asks for it from you" : "Optional: a code from your phone, besides your password"}
    >
      {setup ? <TwoFactorSetup start={on ? "Show the new QR code" : "Show the QR code"} done="Done" onDone={() => setSetup(false)} />
        : codes ? <BackupCodes codes={codes} done={<Button onClick={() => setCodes(null)}>Done</Button>} />
          : !on ? (ready ? <Button variant="secondary" onClick={() => setSetup(true)}>Set up 2FA</Button> : <p className="text-muted">Not available yet: VAULT_KEY is missing on the server.</p>) : (
            <div className="space-y-4">
              {codesLeft <= 3 && <Notice tone="warn">{codesLeft ? `Only ${codesLeft} backup codes left.` : "No backup codes left."} Make new ones, so you can still sign in without your phone.</Notice>}
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => setSetup(true)}>New phone</Button>
                <Button variant="secondary" disabled={pending} onClick={renew}>{pending ? "Working…" : "New backup codes"}</Button>
                {!required && (
                  <FormDialog label="Turn off" variant="danger" title="Turn off 2FA?" description="Then your password alone is enough to sign in." action={turnOffTwoFactorAction} submit="Turn off 2FA">
                    <PasswordField label="Your password" name="own-password" autoComplete="current-password" autoFocus required maxLength={200} />
                    <Field label="A code from your app" hint="Or one of your backup codes."><CodeInput focus={false} /></Field>
                  </FormDialog>
                )}
              </div>
              <p className="type-hint text-hint"><span className="num">{codesLeft}</span> backup codes left. New ones replace the old ones.</p>
            </div>
          )}
    </Card>
  );
}
