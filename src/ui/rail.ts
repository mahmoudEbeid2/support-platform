/** The menu rail: `auto` shows labels on wide screens only. The button stores a choice in a cookie, so the server draws it right at once. */
export type RailState = "auto" | "open" | "closed";
export const RAIL_COOKIE = "rail";
export const railState = (value: string | undefined): RailState => (value === "open" || value === "closed" ? value : "auto");
