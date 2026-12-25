"use client";

import { WandSparkles } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Badge, Button, Field, Textarea } from "@/ui/kit";
import { PasswordField } from "@/ui/password-field";

const LETTERS = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789-_.!@#%+=";
const LENGTH = 20;
/** Without letters that look alike. */
function newPassword() {
  let out = "";
  // Above this, the first letters of the list would come more often.
  const limit = 256 - (256 % LETTERS.length);
  while (out.length < LENGTH) for (const b of crypto.getRandomValues(new Uint8Array(32))) if (b < limit && out.length < LENGTH) out += LETTERS[b % LETTERS.length];
  return out;
}

/** Something that is saved already: it can be replaced or removed, never seen here. */
export function Saved({ label, name, children }: { label: string; name: string; children: (keep: ReactNode) => ReactNode }) {
  const [state, setState] = useState<"keep" | "replace" | "remove">("keep");
  const keep = <button type="button" className="type-hint rounded-control text-muted hover:text-fg" onClick={() => setState("keep")}>Keep the saved one</button>;
  if (state === "replace") return children(keep);
  return (
    <div className="space-y-1">
      <p className="type-label text-fg-2">{label}</p>
      <div className="flex min-h-9 flex-wrap items-center gap-2">
        {state === "keep" ? (
          <>
            <Badge tone="ok">Saved</Badge>
            <Button variant="secondary" onClick={() => setState("replace")}>Replace</Button>
            <Button variant="ghost" onClick={() => setState("remove")}>Remove</Button>
          </>
        ) : <><input type="hidden" name={`remove-${name}`} value="1" /><span className="text-warn-text">Removed when you save.</span> {keep}</>}
      </div>
    </div>
  );
}

function PasswordInput({ keep, start = "" }: { keep?: ReactNode; start?: string }) {
  const [value, setValue] = useState(start);
  return (
    <PasswordField
      label="Password" name="password" autoComplete="new-password" maxLength={1000} value={value} onChange={(e) => setValue(e.target.value)}
      action={<span className="flex gap-3">{keep}<button type="button" className="type-hint inline-flex items-center gap-1 rounded-control text-brand hover:underline" onClick={() => setValue(newPassword())}><WandSparkles size={12} aria-hidden /> Generate</button></span>}
      hint="Encrypted before it is saved. Only the people you give it to can open it."
    />
  );
}

const Notes = ({ keep }: { keep?: ReactNode }) => (
  <div className="space-y-1">
    <Field label="Private notes" hint="Encrypted like the password: recovery answers, a PIN, who to call."><Textarea name="notes" rows={2} maxLength={10_000} autoComplete="off" /></Field>
    {keep}
  </div>
);

/** The password and the private notes. `true`: one is saved already. `start`: a new password that is known. */
export const SecretInputs = ({ password, notes, start }: { password?: boolean; notes?: boolean; start?: string }) => (
  <>
    {password ? <Saved label="Password" name="password">{(keep) => <PasswordInput keep={keep} />}</Saved> : <PasswordInput start={start} />}
    {notes ? <Saved label="Private notes" name="notes">{(keep) => <Notes keep={keep} />}</Saved> : <Notes />}
  </>
);
