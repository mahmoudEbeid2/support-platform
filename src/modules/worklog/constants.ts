// Pure data: the browser uses it too.
export const WORK_TYPES = ["design", "technical", "content", "seo", "other"] as const;
export type WorkType = (typeof WORK_TYPES)[number];
export const WORK_LABELS: Record<WorkType, string> = { design: "Design", technical: "Technical", content: "Content", seo: "SEO", other: "Other" };

/** The ones that can have a reminder. */
export const REMINDED = ["design", "technical"] as const;
export type RemindedType = (typeof REMINDED)[number];
