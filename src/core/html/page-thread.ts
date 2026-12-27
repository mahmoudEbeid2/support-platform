import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { PageUnreadable } from "./unreadable";

/** For one page. Large real ones take a fraction of a second. */
export const READ_LIMIT_MS = 5_000;
const START_LIMIT_MS = 30_000;
const MEMORY_MB = 512;
/** Two, so one bad page doesn't hold up the others. */
const THREADS = 2;
const IDLE_MS = 30_000;

export type PageReply = { ready: true } | { value: unknown } | { error: string; unreadable: boolean };
interface Job { task: string; args: unknown[]; resolve(value: unknown): void; reject(err: Error): void }

const queue: Job[] = [];
const idle: { worker: Worker; stop: NodeJS.Timeout }[] = [];
let running = 0;

function start() {
  // Built by scripts/build-node.mjs. It gets no settings: it reads pages of strangers and needs no secrets.
  const worker = new Worker(/* turbopackIgnore: true */ join(/* turbopackIgnore: true */ process.cwd(), "dist", "html-thread.mjs"), {
    env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: MEMORY_MB },
  });
  running++;
  // Without a listener, an error in the thread would end the whole process.
  worker.on("error", () => undefined);
  worker.on("exit", () => {
    running--;
    const at = idle.findIndex((i) => i.worker === worker);
    if (at >= 0) clearTimeout(idle.splice(at, 1)[0]!.stop);
    next();
  });
  return worker;
}

function next() {
  while (queue.length && (idle.length || running < THREADS)) {
    const rested = idle.pop();
    if (rested) clearTimeout(rested.stop);
    run(rested?.worker ?? start(), queue.shift()!, !!rested);
  }
}

function run(worker: Worker, job: Job, ready: boolean) {
  let timer: NodeJS.Timeout | undefined;
  const end = (err: Error | null, value?: unknown) => {
    clearTimeout(timer);
    worker.off("message", onMessage).off("error", onError).off("exit", onExit);
    if (err) job.reject(err);
    else job.resolve(value);
  };
  const limit = (ms: number, err: Error) => {
    clearTimeout(timer);
    // The only way to stop code that is busy.
    timer = setTimeout(() => { end(err); void worker.terminate(); }, ms);
  };
  const send = () => {
    limit(READ_LIMIT_MS, new PageUnreadable(`it took longer than ${READ_LIMIT_MS / 1000} seconds`));
    worker.postMessage({ task: job.task, args: job.args });
  };
  const onMessage = (reply: PageReply) => {
    if ("ready" in reply) return send();
    if ("error" in reply) end(reply.unreadable ? new PageUnreadable(reply.error) : new Error(reply.error));
    else end(null, reply.value);
    // The process can end while a thread has nothing to do.
    worker.unref();
    idle.push({ worker, stop: setTimeout(() => void worker.terminate(), IDLE_MS).unref() });
    next();
  };
  const onError = (err: Error & { code?: string }) => end(err.code === "ERR_WORKER_OUT_OF_MEMORY" ? new PageUnreadable("it needs too much memory") : err);
  const onExit = () => end(new Error("The thread that reads pages stopped"));
  worker.on("message", onMessage).on("error", onError).on("exit", onExit);
  worker.ref();
  if (ready) send();
  else limit(START_LIMIT_MS, new Error("The thread that reads pages didn't start"));
}

/**
 * Runs a function from worker/html-thread.ts in a thread of its own, with limits for time and
 * memory. For everything that parses a page or runs patterns over it, so a page that was made
 * to be slow can't stop the worker or the app. Rejects with `PageUnreadable` for such a page.
 */
export const inPageThread = <F extends (html: string, ...rest: never[]) => unknown>(task: string) => (...args: Parameters<F>) =>
  new Promise<ReturnType<F>>((resolve, reject) => {
    queue.push({ task, args, resolve: resolve as (value: unknown) => void, reject });
    next();
  });
