import { AsyncLocalStorage } from "node:async_hooks";

const store = new AsyncLocalStorage<true>();

/**
 * For a first look at a site: first values and baselines are saved, and nobody is
 * alerted. Problems are left for the next normal run, which finds and tells them.
 */
export const silently = <T>(fn: () => Promise<T>): Promise<T> => store.run(true, fn);
export const isSilent = () => store.getStore() === true;
