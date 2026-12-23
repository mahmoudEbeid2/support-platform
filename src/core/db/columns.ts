import { timestamp, uuid } from "drizzle-orm/pg-core";

export const ts = () => timestamp({ withTimezone: true });
export const id = () => uuid().primaryKey().defaultRandom();
export const createdAt = () => ts().notNull().defaultNow();
export const timestamps = () => ({
  createdAt: createdAt(),
  updatedAt: ts()
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});
