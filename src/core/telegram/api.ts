/** One call to the Telegram bot API. */
export type TelegramApi = <T = unknown>(method: string, body?: Record<string, unknown>) => Promise<T>;

export const telegramApi = (token: string): TelegramApi => async <T>(method: string, body: Record<string, unknown> = {}) => {
  if (!token) throw new Error("Telegram isn't set up");
  let res: Response;
  try {
    res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    // Never surface the URL: it contains the bot token.
    throw new Error(`Telegram: ${(err as Error).name}`);
  }
  const answer = (await res.json().catch(() => null)) as { result?: T; description?: string } | null;
  if (!res.ok || !answer) throw new Error(`Telegram: ${answer?.description ?? `HTTP ${res.status}`}`);
  return answer.result as T;
};
