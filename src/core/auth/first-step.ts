import { cookies } from "next/headers";
import { TOKEN_MINUTES } from "./tokens";

/** Between the password and the code. The cookie signs nobody in: the token only says that the first step was right. */
export interface FirstStep { token: string; remember: boolean; next: string }

const NAME = "support-first-step";

export async function rememberFirstStep(step: FirstStep) {
  (await cookies()).set(NAME, JSON.stringify(step), { httpOnly: true, sameSite: "lax", secure: process.env.AUTH_URL?.startsWith("https://") ?? false, maxAge: TOKEN_MINUTES.code * 60, path: "/login" });
}

export async function firstStep(): Promise<FirstStep | null> {
  try {
    const { token, remember, next } = JSON.parse((await cookies()).get(NAME)?.value ?? "null") as FirstStep;
    return typeof token === "string" ? { token, remember: remember === true, next: String(next) } : null;
  } catch {
    return null;
  }
}

export const forgetFirstStep = async () => void (await cookies()).set(NAME, "", { path: "/login", maxAge: 0 });
