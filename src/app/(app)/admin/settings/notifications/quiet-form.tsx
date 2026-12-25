"use client";

import { useState } from "react";
import { saveQuietAction } from "@/core/notifications/rules/actions";
import { SettingsForm } from "@/ui/form";
import { Field, Input, Switch } from "@/ui/kit";

export function QuietForm({ from, to, timezone }: { from: string; to: string; timezone: string }) {
  const [on, setOn] = useState(Boolean(from));
  return (
    <SettingsForm action={saveQuietAction} submit="Save" variant="secondary">
      <label className="flex items-center gap-3"><Switch name="quiet" checked={on} onChange={(e) => setOn(e.target.checked)} /> <span className="type-label">Keep email, Telegram and push quiet at night</span></label>
      {on && (
        <div className="grid max-w-md grid-cols-2 gap-4">
          <Field label="From"><Input name="from" type="time" required defaultValue={from || "00:00"} className="num" /></Field>
          <Field label="To" hint={`Time in ${timezone}.`}><Input name="to" type="time" required defaultValue={to || "08:00"} className="num" /></Field>
        </div>
      )}
    </SettingsForm>
  );
}
