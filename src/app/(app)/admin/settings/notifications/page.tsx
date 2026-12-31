import type { Metadata } from "next";
import Link from "next/link";
import { Fragment } from "react";
import { requirePage } from "@/core/auth/session";
import { CATEGORY_LABELS, CHANNEL_LABELS, CHANNELS, SEVERITY_LABELS, TYPE_LABELS } from "@/core/notifications/categories";
import { deleteOverrideAction, deleteRuleAction, resetRuleAction } from "@/core/notifications/rules/actions";
import { pushSettings } from "@/core/push/keys";
import { listRules, ruleOptions, usedCategories, type RuleView } from "@/core/notifications/rules/service";
import { whoHears } from "@/core/notifications/audience";
import { ActionButton } from "@/ui/form";
import { Badge, Card, Notice, Table, textLink } from "@/ui/kit";
import { NewsIcon } from "@/ui/news";
import { TargetChips } from "@/ui/target-chip";
import { SettingsFrame } from "../settings-frame";
import { AudienceCard } from "./audience";
import { ChannelSwitch, RuleSwitch } from "./channel-switch";
import { PushCard } from "./push-card";
import { QuietForm } from "./quiet-form";
import { OverrideDialog, RuleDialog } from "./rule-dialog";

export const metadata: Metadata = { title: "Who hears about what" };

const minutes = (n: number) => (n % 60 ? `${n} min` : `${n / 60} h`);

export default async function NotificationRulesPage({ searchParams }: { searchParams: Promise<{ site?: string }> }) {
  const user = await requirePage("core.settings.manage");
  const [{ rules, overrides, kinds, quiet, empty }, options] = await Promise.all([listRules(user), ruleOptions(user)]);
  const wanted = (await searchParams).site;
  const audience = await whoHears(user, options.sites.some((s) => s.id === wanted) ? wanted! : null);
  const push = user.isOwner ? await pushSettings(user) : null;
  const categories = usedCategories(user);
  const label = (r: RuleView) => [CATEGORY_LABELS[r.category].label, r.name].filter(Boolean).join(": ");
  const kindLabel = (key: string) => kinds.find((k) => k.key === key)?.label ?? key;
  const about = (r: RuleView) => {
    if (!r.kinds.length) return null;
    const [first, second, ...rest] = r.kinds.map(kindLabel);
    return [first, second].filter(Boolean).join(", ") + (rest.length ? ` and ${rest.length} more` : "");
  };
  return (
    <SettingsFrame user={user} here="/admin/settings/notifications" title="Who hears about what?" sub="The bell, email, Telegram and push, for each kind of news." action={<RuleDialog categories={categories} kinds={kinds} options={options} />}>
      {empty.length > 0 && (
        <Notice tone="warn" title="Some roles have nobody in them">
          {empty.map((e) => <span key={e.role} className="block">No one has the {e.role} role — {e.instead}s get these for now.</span>)}
        </Notice>
      )}
      <Table head={[{ label: "About", className: "md:w-1/3" }, { label: "Who", className: "w-1/4 max-sm:hidden" }, ...CHANNELS.map((c) => ({ label: CHANNEL_LABELS[c], className: "max-md:hidden" })), { label: "How bad", className: "max-xl:hidden" }, <span key="on" className="block text-end">On</span>]}>
        {categories.map((c) => (
          <Fragment key={c}>
            {rules.filter((r) => r.category === c).map((r, i) => (
              <tr key={r.id} className={r.enabled ? undefined : "[&>td:not(:last-child)]:opacity-50"}>
                <td>
                  <div className="flex items-start gap-2.5">
                    {i === 0 ? <NewsIcon category={c} className="mt-0.5" /> : <span aria-hidden className="w-4 shrink-0" />}
                    <div className="min-w-0 space-y-1">
                      <p className="type-label">{r.name || CATEGORY_LABELS[c].label}{r.name && i === 0 && <span className="type-hint block font-normal text-hint">{CATEGORY_LABELS[c].label}</span>}</p>
                      <p className="type-hint text-muted">{about(r) ?? CATEGORY_LABELS[c].hint}</p>
                      {!r.enabled && <Badge tone="off">Off</Badge>}
                      {r.changed && <p className="type-hint flex flex-wrap items-center gap-x-1.5 text-muted">Differs from the default · <ActionButton variant="ghost" className="h-6 px-1.5 text-brand" action={resetRuleAction.bind(null, r.id)} done="It is the default again." title="Reset to default?" confirm={`"${label(r)}" goes back to how we set it up. Your changes to it are gone.`}>Reset to default</ActionButton></p>}
                      {r.siteScope === "sites" && <Badge>{r.siteIds.length === 1 ? (options.sites.find((s) => s.id === r.siteIds[0])?.name ?? "1 site") : `${r.siteIds.length} sites`}</Badge>}
                      {r.ticketTypes.length > 0 && <p className="type-hint text-muted">Only {r.ticketTypes.map((t) => TYPE_LABELS[t].toLowerCase()).join(", ")} tickets</p>}
                      {r.maxDays && <Badge>{r.maxDays} days before</Badge>}
                      {r.escalateMinutes && <div className="type-hint flex flex-wrap items-center gap-1.5 text-muted">After {minutes(r.escalateMinutes)}: <TargetChips targets={r.escalateTargets} names={options} /></div>}
                      <div className="space-y-2 sm:hidden"><TargetChips targets={r.targets} names={options} /></div>
                      <div className="flex gap-4 pt-1 md:hidden">{CHANNELS.map((ch) => <span key={ch} className="type-hint flex flex-col gap-1 whitespace-nowrap text-muted"><ChannelSwitch rule={{ id: r.id, label: label(r) }} channel={ch} on={r.channels.includes(ch)} /> {CHANNEL_LABELS[ch]}</span>)}</div>
                    </div>
                  </div>
                </td>
                <td className="max-sm:hidden"><TargetChips targets={r.targets} names={options} /></td>
                {CHANNELS.map((ch) => <td key={ch} className="max-md:hidden"><ChannelSwitch rule={{ id: r.id, label: label(r) }} channel={ch} on={r.channels.includes(ch)} /></td>)}
                <td className="text-fg-2 max-xl:hidden">{SEVERITY_LABELS[r.minSeverity]}</td>
                <td>
                  <div className="flex items-center justify-end gap-2 max-sm:flex-col max-sm:items-end sm:-mt-1.5">
                    <RuleDialog rule={r} categories={categories} kinds={kinds} options={options} />
                    <RuleSwitch rule={{ id: r.id, label: label(r) }} on={r.enabled} />
                    {!r.fixed && <ActionButton variant="danger" action={deleteRuleAction.bind(null, r.id)} title="Delete this rule?" confirm={`"${label(r)}" stops. The other rules stay as they are.`}>Delete</ActionButton>}
                  </div>
                </td>
              </tr>
            ))}
          </Fragment>
        ))}
      </Table>
      {(audience.warnings.bot || audience.warnings.group) && <Notice tone="warn" title={audience.warnings.bot ? "Telegram isn't set up" : "The Telegram group isn't set"}><Link href="/admin/settings/telegram" className={textLink}>{audience.warnings.bot ? "Add the bot" : "Add the group"}</Link>. {audience.warnings.bot ? "Until then nobody gets anything on Telegram." : "Until then only people who connected their own Telegram get it there."}</Notice>}
      <div id="who"><AudienceCard list={audience.list} siteId={audience.site?.id ?? null} sites={options.sites} /></div>
      <Card title="Sites with their own people" hint="For these sites, they hear about it instead of the people above. The Owners still hear about what is critical" actions={<OverrideDialog categories={categories} options={options} />}>
        {overrides.length ? (
          <ul className="divide-y divide-line">
            {overrides.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0">
                <div className="min-w-40 flex-1"><p className="type-label">{o.site.name}</p><p className="type-hint flex items-center gap-1.5 text-muted"><NewsIcon category={o.category} size={14} /> {CATEGORY_LABELS[o.category].label}</p></div>
                <TargetChips targets={o.targets} names={options} />
                <ActionButton variant="danger" action={deleteOverrideAction.bind(null, o.id)} done="Removed." title={`Remove this for ${o.site.name}?`} confirm="The people in the rules hear about it again.">Remove</ActionButton>
              </li>
            ))}
          </ul>
        ) : <p className="text-muted">Every site follows the rules above.</p>}
      </Card>
      <Card title="Quiet hours" hint="Only critical news goes out by email, Telegram and push then. The rest comes in one summary at the end. The bell always gets everything.">
        <QuietForm from={quiet.from} to={quiet.to} timezone={user.workspace.timezone} />
      </Card>
      {push && <div id="push"><PushCard {...push} /></div>}
    </SettingsFrame>
  );
}
