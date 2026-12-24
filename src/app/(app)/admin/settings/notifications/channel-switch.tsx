"use client";

import { CHANNEL_LABELS, type Channel } from "@/core/notifications/categories";
import { setMuteAction, switchRuleAction } from "@/core/notifications/rules/actions";
import type { NewsCategory } from "@/core/notifications/categories";
import { useAction } from "@/ui/form";
import { Switch } from "@/ui/kit";

/** A channel of a rule, in the table. */
export function ChannelSwitch({ rule, channel, on }: { rule: { id: string; label: string }; channel: Channel; on: boolean }) {
  const [pending, run] = useAction();
  return <Switch aria-label={`${rule.label}: ${CHANNEL_LABELS[channel]}`} checked={on} disabled={pending} onChange={() => run(() => switchRuleAction(rule.id, { channel, on: !on }), "Saved.")} />;
}

export function RuleSwitch({ rule, on }: { rule: { id: string; label: string }; on: boolean }) {
  const [pending, run] = useAction();
  return <Switch aria-label={`${rule.label}: on`} checked={on} disabled={pending} onChange={() => run(() => switchRuleAction(rule.id, { enabled: !on }), on ? "Turned off." : "Turned on.")} />;
}

/** What a person hears about, on their own page. */
export function MuteSwitch({ category, label, channel, muted, fixed }: { category: NewsCategory; label: string; channel: Channel; muted: boolean; fixed: boolean }) {
  const [pending, run] = useAction();
  return <Switch aria-label={`${label}: ${CHANNEL_LABELS[channel]}`} checked={!muted} disabled={pending || fixed} onChange={() => run(() => setMuteAction(category, channel, !muted), "Saved.")} />;
}
