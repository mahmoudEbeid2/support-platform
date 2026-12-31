import { pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { id, timestamps } from "@/core/db/columns";
import { users } from "@/core/users/schema";
import { workspaceId } from "@/core/workspaces/schema";

/** The settings nobody may read back: they are saved, used and replaced, never shown. */
export const SECRET_NAMES = ["smtp_password", "resend_api_key", "telegram_bot_token", "vapid_private_key", "globalping_token", "seed_inbox_password", "spamhaus_dqs_key"] as const;
export type SecretName = (typeof SECRET_NAMES)[number];

export const workspaceSecrets = pgTable(
  "workspace_secrets",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text({ enum: SECRET_NAMES }).notNull(),
    valueEnc: text().notNull(),
    changedBy: uuid().references(() => users.id),
    ...timestamps(),
  },
  (t) => [unique().on(t.workspaceId, t.name)],
);
