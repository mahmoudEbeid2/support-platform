import { sql } from "drizzle-orm";
import { db } from "@/core/db/client";
import { decrypt, encrypt, keyId } from "./crypto";

/**
 * Closes everything with a new key: every column that ends in `_enc`, of every
 * table. All or nothing. Values that have the new key already stay, so running
 * it again changes nothing.
 */
export async function rotateSecrets(from: Buffer, to: Buffer) {
  const done: { place: string; changed: number }[] = [];
  await db.transaction(async (tx) => {
    const { rows: columns } = await tx.execute<{ table: string; column: string }>(sql`
      select table_name as "table", column_name as "column" from information_schema.columns
      where table_schema = 'public' and column_name like '%\\_enc' order by 1, 2`);
    for (const { table, column } of columns) {
      const [t, c] = [sql.identifier(table), sql.identifier(column)];
      // Nobody may save with the old key in between.
      await tx.execute(sql`lock table ${t} in share row exclusive mode`);
      const { rows } = await tx.execute<{ id: string; value: string }>(sql`select id::text as id, ${c} as value from ${t} where ${c} is not null`);
      let changed = 0;
      for (const { id, value } of rows) {
        if (value.split(".")[1] === keyId(to)) continue;
        const place = { table, column, id };
        await tx.execute(sql`update ${t} set ${c} = ${encrypt(decrypt(value, place, from), place, to)} where id = ${id}::uuid`);
        changed++;
      }
      done.push({ place: `${table}.${column}`, changed });
    }
  });
  return done;
}
