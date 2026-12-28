import { bigint, index, integer, jsonb, pgTable, primaryKey, text, unique, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { createdAt, id, ts } from "@/core/db/columns";
import { sites } from "@/core/sites/schema";
import { users } from "@/core/users/schema";
import { workspaceId } from "@/core/workspaces/schema";
import type { NoteData } from "./constants";

/** Counts every change of a workspace's chat. Its row is locked until the change is saved, so nobody ever sees 8 before 7. */
export const chatCounters = pgTable("chat_counters", {
  workspaceId: workspaceId().primaryKey(),
  last: bigint({ mode: "number" }).notNull(),
});

export const chatMessages = pgTable(
  "chat_messages",
  {
    id: id(),
    workspaceId: workspaceId(),
    /** Null: the General channel. */
    siteId: uuid().references(() => sites.id),
    /** Its place in the conversation. */
    seq: bigint({ mode: "number" }).notNull(),
    /** Its last change. The same as `seq` until it is edited, deleted or gets a reaction. */
    rev: bigint({ mode: "number" }).notNull(),
    /** `note`: written by the app, such as "made a ticket from this". */
    kind: text({ enum: ["message", "note"] }).notNull().default("message"),
    authorId: uuid()
      .notNull()
      .references(() => users.id),
    /** Markdown. Empty after it was deleted. */
    body: text().notNull(),
    /** Of a note: what it is about, as it is now. The body says it too, in words. */
    data: jsonb().$type<NoteData>(),
    replyToId: uuid().references((): AnyPgColumn => chatMessages.id),
    editedAt: ts(),
    deletedAt: ts(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.workspaceId, t.seq), index().on(t.workspaceId, t.siteId, t.seq), index().on(t.workspaceId, t.rev)],
);

export const chatReactions = pgTable(
  "chat_reactions",
  {
    workspaceId: workspaceId(),
    messageId: uuid()
      .notNull()
      .references(() => chatMessages.id),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    emoji: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.userId, t.emoji] })],
);

/** The files themselves are on disk, see `core/files`. */
export const chatAttachments = pgTable(
  "chat_attachments",
  {
    id: id(),
    workspaceId: workspaceId(),
    /** Null while the message is still being written. */
    messageId: uuid().references(() => chatMessages.id),
    fileName: text().notNull(),
    mime: text().notNull(),
    size: integer().notNull(),
    storageKey: text().notNull().unique(),
    uploadedBy: uuid()
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.messageId), index().on(t.uploadedBy)],
);

/** How far someone has read a channel. */
export const chatReads = pgTable(
  "chat_reads",
  {
    workspaceId: workspaceId(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    /** "general" or the id of a site. */
    channel: text().notNull(),
    lastReadSeq: bigint({ mode: "number" }).notNull(),
    updatedAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId, t.channel] })],
);
