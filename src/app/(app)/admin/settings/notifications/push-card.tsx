import { CircleAlert, CircleCheck, CircleOff } from "lucide-react";
import { generatePushKeysAction, removePushKeysAction, replacePushKeysAction, savePushContactAction } from "@/core/push/actions";
import type { pushSettings } from "@/core/push/keys";
import { CopyButton } from "@/ui/copy-button";
import { ActionButton, SettingsForm } from "@/ui/form";
import { Badge, Card, Field, Input, Notice } from "@/ui/kit";
import { SourceNote, VaultLocked } from "../sending-parts";

/** The keys for push notifications. The private one can be made, replaced and removed, never read. */
export function PushCard({ secret, publicKey, subject, subjectInUse, ready, locked, devices }: Awaited<ReturnType<typeof pushSettings>>) {
  const contact = (
    <Field label="Contact address" hint="Google, Apple and Mozilla can see it, to write to when something is wrong. An email address or an https address.">
      <Input name="subject" defaultValue={subject.replace(/^mailto:/, "")} placeholder={subjectInUse.replace(/^mailto:/, "") || "support@example.com"} required={!subjectInUse} maxLength={200} />
    </Field>
  );
  return (
    <Card
      title={<span className="flex flex-wrap items-center gap-2">Push notifications {ready ? <Badge tone="ok" icon={CircleCheck}>On</Badge> : <Badge tone="off" icon={CircleOff}>Not set up</Badge>}</span>}
      hint="For phones and computers, also when the app is closed. Everyone turns it on for their own devices, under Your account"
    >
      <div className="space-y-6">
        {locked && <VaultLocked problem={locked} />}
        {secret.source === null ? (
          <SettingsForm action={generatePushKeysAction} submit="Make the keys" pendingLabel="Working…">
            <p className="text-fg-2">Push needs two keys that belong together. They are made here once, and the private one is never shown.</p>
            {contact}
          </SettingsForm>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="min-w-0 space-y-1">
                <p className="type-label text-fg-2">Public key</p>
                <div className="flex min-h-9 items-center gap-2"><span className="num type-hint truncate">{publicKey}</span> <CopyButton text={publicKey} what="The public key" /></div>
                <p className="type-hint text-hint">Not a secret: every browser gets it.</p>
              </div>
              <div className="space-y-1">
                <p className="type-label text-fg-2">Private key</p>
                <div className="flex min-h-9 flex-wrap items-center gap-2">
                  {secret.broken ? <Badge tone="bad" icon={CircleAlert}>Can&apos;t be opened</Badge> : <Badge tone="ok" icon={CircleCheck}>Saved</Badge>}
                  {!locked && <ActionButton action={replacePushKeysAction} title="Make new keys?" confirm={`${devices === 1 ? "The device that is" : `All ${devices} devices that are`} turned on now has to be turned on again by its owner. Do this when someone may have seen the private key.`}>Replace</ActionButton>}
                  {secret.source === "dashboard" && <ActionButton variant="danger" action={removePushKeysAction} title="Remove the keys?" confirm="Push notifications stop for everyone. If the server env has keys, those are used from now on.">Remove</ActionButton>}
                </div>
                <p className="type-hint text-hint"><SourceNote source={secret.source} /> · <span className="num">{devices}</span> device{devices === 1 ? "" : "s"}</p>
              </div>
            </div>
            {secret.broken && <Notice tone="error">It was saved with another VAULT_KEY. Make new keys, or put the old vault key back.</Notice>}
            <SettingsForm action={savePushContactAction} submit="Save" variant="secondary">{contact}</SettingsForm>
          </>
        )}
      </div>
    </Card>
  );
}
