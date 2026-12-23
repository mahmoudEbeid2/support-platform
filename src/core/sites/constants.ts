export const LINK_TYPES = ["design", "technical", "new_design", "content", "other", "custom"] as const;
export type LinkType = (typeof LINK_TYPES)[number];

export const RESPONSIBILITIES = ["technical", "design", "content", "owner"] as const;
export type Responsibility = (typeof RESPONSIBILITIES)[number];
