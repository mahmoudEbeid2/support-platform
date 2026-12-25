import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect, unstable_rethrow } from "next/navigation";
import { ZodError } from "zod";
import { ConfirmError, UserError } from "./errors";
import { FLASH } from "./flash";

export type FormState = { error?: string; ok?: string; /** Needs the person's own password first. */ confirm?: true } | null;

const label = (path: PropertyKey[]) => {
  const key = path.filter((p) => typeof p === "string").at(-1);
  return key ? `${String(key).replace(/([A-Z])/g, " $1").toLowerCase().replace(/^./, (c) => c.toUpperCase())}: ` : "";
};

/** Turns an error into something safe to show. Redirects pass through. */
export function errorMessage(err: unknown): string {
  unstable_rethrow(err);
  if (err instanceof UserError) return err.message;
  if (err instanceof ZodError) return err.issues[0] ? label(err.issues[0].path) + err.issues[0].message : "Invalid input.";
  console.error("[action]", err);
  return "Something went wrong. Try again.";
}

/** Wraps every mutation: readable errors, and fresh data on the page either way. */
export async function mutate(fn: () => Promise<string | void>): Promise<FormState> {
  try {
    return { ok: (await fn()) ?? "Saved." };
  } catch (err) {
    return { error: errorMessage(err), ...(err instanceof ConfirmError && { confirm: true as const }) };
  } finally {
    revalidatePath("/", "layout");
  }
}

/** Goes to another page, which shows the message in a toast. See `FlashToast`. */
export async function redirectWith(path: string, message: string): Promise<never> {
  (await cookies()).set(FLASH, message, { maxAge: 20, path: "/", sameSite: "lax" });
  redirect(path);
}

/** String fields of a form. Zod drops the keys it doesn't know. */
export const formFields = (fd: FormData) =>
  Object.fromEntries([...fd.entries()].filter((e): e is [string, string] => typeof e[1] === "string"));

export function formJson(fd: FormData, key: string): unknown {
  try {
    return JSON.parse(String(fd.get(key) ?? "null"));
  } catch {
    throw new UserError("Invalid form data.");
  }
}
