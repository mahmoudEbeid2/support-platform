// Pure data: the browser uses it too.
export const TEAM_ICONS = ["users", "palette", "code", "pen", "server", "headset", "megaphone", "shield"] as const;
export type TeamIcon = (typeof TEAM_ICONS)[number];
export const TEAM_ICON_LABELS: Record<TeamIcon, string> = { users: "People", palette: "Design", code: "Code", pen: "Writing", server: "Servers", headset: "Support", megaphone: "Marketing", shield: "Security" };

/** The category colors of the design system. */
export const TEAM_COLORS = ["renewals", "uptime", "speed", "content"] as const;
export type TeamColor = (typeof TEAM_COLORS)[number];
export const TEAM_COLOR_LABELS: Record<TeamColor, string> = { renewals: "Purple", uptime: "Blue", speed: "Pink", content: "Orange" };
