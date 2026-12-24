import { Globe, Send, Users } from "lucide-react";
import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { CATEGORY_LABELS } from "@/core/notifications/categories";
import { categoriesOfTeams } from "@/core/notifications/rules/service";
import { deleteTeamAction, testTeamGroupAction } from "@/core/teams/actions";
import { listTeams, teamOptions } from "@/core/teams/service";
import { ActionButton } from "@/ui/form";
import { Avatar, Badge, Empty } from "@/ui/kit";
import { NewsIcon } from "@/ui/news";
import { TeamIcon } from "@/ui/team";
import { SettingsFrame } from "../settings-frame";
import { TeamDialog } from "./team-dialog";

export const metadata: Metadata = { title: "Teams" };

const SHOWN = 6;

export default async function TeamsPage() {
  const user = await requirePage("teams.manage");
  const [teams, options, hears] = await Promise.all([listTeams(user), teamOptions(user), categoriesOfTeams(user)]);
  return (
    <SettingsFrame user={user} here="/admin/settings/teams" title="Teams" sub="Groups of people who hear about the same things." action={<TeamDialog options={options} />}>
      {teams.length ? (
        <ul className="divide-y divide-line rounded-card border border-line bg-surface-1">
          {teams.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center gap-x-4 gap-y-3 p-4">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-control border border-line-strong bg-surface-2"><TeamIcon icon={t.icon} color={t.color} /></span>
              <div className="min-w-48 flex-1">
                <h2 className="type-label wrap-anywhere">{t.name}</h2>
                {t.description && <p className="type-hint wrap-anywhere text-muted">{t.description}</p>}
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {hears[t.id]?.map((c) => <span key={c} className="type-hint inline-flex items-center gap-1 rounded-full border border-line-strong bg-surface-2 px-2 py-0.5 text-fg-2"><NewsIcon category={c} size={12} /> {CATEGORY_LABELS[c].label}</span>)}
                  {t.siteScope === "sites" && <Badge icon={Globe}>{t.siteIds.length === 1 ? "1 site" : `${t.siteIds.length} sites`}</Badge>}
                  {t.telegramChatId && <Badge icon={Send}>Own Telegram group</Badge>}
                </div>
              </div>
              <div className="flex items-center" title={t.members.map((m) => m.name).join(", ")}>
                {t.members.slice(0, SHOWN).map((m) => <span key={m.id} className={m.active ? "-ms-1.5 first:ms-0" : "-ms-1.5 opacity-50 first:ms-0"}><Avatar name={m.name} /></span>)}
                <span className="type-hint ms-2 text-muted">{t.members.length === 0 ? "Nobody yet" : t.members.length > SHOWN ? `and ${t.members.length - SHOWN} more` : <span className="sr-only">{t.members.map((m) => m.name).join(", ")}</span>}</span>
              </div>
              <div className="ms-auto flex flex-wrap items-center gap-2">
                {t.telegramChatId && <ActionButton action={testTeamGroupAction.bind(null, t.id)}>Send test</ActionButton>}
                <TeamDialog team={t} options={options} />
                <ActionButton variant="danger" action={deleteTeamAction.bind(null, t.id)} title={`Delete ${t.name}?`} confirm="Its members stay. News for this team won't reach them any more, unless they get it in another way.">Delete</ActionButton>
              </div>
            </li>
          ))}
        </ul>
      ) : <Empty icon={Users}>No teams yet. Add one for design, development or content, then choose what each one hears about.</Empty>}
    </SettingsFrame>
  );
}
