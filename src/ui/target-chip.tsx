import { AtSign, BellRing, Hourglass, Send, Shield, UserCheck, UserRound, Users, Wrench, ShieldCheck, type LucideIcon } from "lucide-react";
import type { RuleOptions } from "@/core/notifications/rules/service";
import type { Target } from "@/core/recipients/targets";
import type { Responsibility } from "@/core/sites/constants";
import { Badge } from "./kit";
import { TEAM_ICON } from "./team";

const RESPONSIBLE: Record<Responsibility, string> = { technical: "Technical person of the site", renewals: "Renewals person of the site", design: "Designer of the site", content: "Content person of the site", owner: "Owner of the site" };
type Names = Pick<RuleOptions, "teams" | "roles" | "people">;

/** The words for a target. Null: it doesn't exist any more. */
export function targetLook(t: Target, names: Names): { label: string; hint: string; icon: LucideIcon } | null {
  switch (t.type) {
    case "team": {
      const team = names.teams.find((x) => x.id === t.id);
      return team ? { label: team.name, hint: "Team", icon: TEAM_ICON[team.icon] } : null;
    }
    case "role": {
      const role = names.roles.find((x) => x.id === t.id);
      return role ? { label: role.name, hint: "Everyone with this role", icon: Shield } : null;
    }
    case "user": {
      const person = names.people.find((x) => x.id === t.id);
      return person ? { label: person.name, hint: person.email, icon: UserRound } : null;
    }
    case "everyone": return { label: "Everyone", hint: "Who may see the site", icon: Users };
    case "owners": return { label: "Owners", hint: "Everyone with the Owner role", icon: ShieldCheck };
    case "alert_list": return { label: "Alert list", hint: "The emails and the Telegram group in the settings", icon: BellRing };
    case "alert_group": return { label: "Telegram group", hint: "The one in the settings, only on Telegram", icon: Send };
    case "site_responsible": return t.responsibility ? { label: RESPONSIBLE[t.responsibility], hint: "From the settings of the site", icon: Wrench } : { label: "Everyone responsible for the site", hint: "From the settings of the site", icon: Wrench };
    case "alert_fallback": return { label: "Alert list, if nobody else", hint: "Only when the others are nobody", icon: BellRing };
    case "ticket_requester": return { label: "Who asked for it", hint: "When it is answered or done", icon: UserRound };
    case "ticket_assignee": return { label: "Who it is assigned to", hint: "The assignee of the ticket", icon: UserCheck };
    case "ticket_turn": return { label: "Who has to act now", hint: "Whose turn it is on the ticket", icon: Hourglass };
    case "ticket_watchers": return { label: "People on the ticket", hint: "Who opened it, answered or follows it", icon: Users };
    case "mentioned_user": return { label: "Who was mentioned", hint: "With @ and their name", icon: AtSign };
  }
}

export function TargetChips({ targets, names }: { targets: Target[]; names: Names }) {
  const looks = targets.flatMap((t) => targetLook(t, names) ?? []);
  if (!looks.length) return <span className="text-warn-text">Nobody</span>;
  return <span className="flex flex-wrap gap-1.5">{looks.map((l) => <Badge key={l.label + l.hint} icon={l.icon} className="max-w-full overflow-hidden whitespace-normal">{l.label}</Badge>)}</span>;
}
