import { z } from "zod";

/** 0 is off. */
const months = z.coerce.number().int().min(0).max(36);
export const worklogSettingsSchema = z.object({ designMonths: months, technicalMonths: months });
export type WorklogSettings = z.infer<typeof worklogSettingsSchema>;
export const worklogDefaults: WorklogSettings = { designMonths: 0, technicalMonths: 0 };
