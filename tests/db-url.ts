export const WORKERS = 4;

const base = process.env.TEST_DATABASE_URL ?? "postgres://postgres@localhost:5544/support_test";

export const dbUrl = (name: string) => {
  const url = new URL(base);
  url.pathname = `/${name}`;
  return url.href;
};

export const TEMPLATE = new URL(base).pathname.slice(1);
/** Stays empty until `seed.test.ts` fills it: the seeder looks at the whole database. */
export const SEED_DB = `${TEMPLATE}_seed`;
/** Test files run in parallel, each worker on its own database. */
export const workerDb = (n: number | string) => `${TEMPLATE}_${n}`;
