import { Code, Headset, Megaphone, Palette, PenLine, Server, Shield, Users, type LucideIcon } from "lucide-react";
import type { TeamColor, TeamIcon as Icon } from "@/core/teams/constants";
import { categoryColor } from "./charts";

export const TEAM_ICON: Record<Icon, LucideIcon> = { users: Users, palette: Palette, code: Code, pen: PenLine, server: Server, headset: Headset, megaphone: Megaphone, shield: Shield };

/** The sign of a team, in its color. */
export function TeamIcon({ icon, color, size = 16 }: { icon: Icon; color: TeamColor; size?: number }) {
  const Sign = TEAM_ICON[icon];
  return <Sign size={size} aria-hidden style={categoryColor(color)} className="shrink-0" />;
}
