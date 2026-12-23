import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

const create = () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10 });
  // An idle client losing its connection must not crash the process.
  pool.on("error", (err) => console.error("[db] idle client error:", err.message));
  return { pool, db: drizzle(pool, { casing: "snake_case" }) };
};

// Next.js dev reloads modules; keep one pool per process.
const g = globalThis as unknown as { __db?: ReturnType<typeof create> };
const instance = (g.__db ??= create());

export const pool = instance.pool;
export const db = instance.db;

export type Db = typeof db;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
/** Anything that can run a query: the pool or an open transaction. */
export type Executor = Db | Tx;
