import type { RenderedEvent } from "@/core/modules/types";
import { emailSetup, providerName } from "./email/config";
import { deliver, type Delivery, type DeliverOptions } from "./email/deliver";

export const appUrl = (path = "/") => new URL(path, process.env.AUTH_URL ?? "http://localhost:3000").href;

export interface Email {
  to: string;
  subject: string;
  lines: string[];
  actions?: { label: string; href: string }[];
  /** The same key is never sent twice by Resend. For SMTP, `dispatchNotifications` takes care of it. */
  idempotencyKey?: string;
}

/** Filled instead of sending when NODE_ENV=test. */
export const testOutbox: Email[] = [];

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const emailHtml = (m: Email) => `<!doctype html><html><body style="font-family:system-ui,sans-serif;color:#18181b;line-height:1.5;max-width:560px;margin:0 auto;padding:24px">
<h2 style="font-size:18px;margin:0 0 16px">${esc(m.subject)}</h2>
${m.lines.map((l) => `<p style="margin:0 0 8px">${esc(l)}</p>`).join("\n")}
${(m.actions ?? []).map((a) => `<p style="margin:20px 0"><a href="${esc(a.href)}" style="background:#18181b;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">${esc(a.label)}</a></p>`).join("\n")}
</body></html>`;

const emailText = (m: Email) =>
  [m.subject, "", ...m.lines, "", ...(m.actions ?? []).map((a) => `${a.label}: ${a.href}`)].join("\n");

/** With the primary provider, or the fallback when that one fails. Throws a `DeliveryError` when nobody could send it. */
export async function sendEmail(m: Email, options: DeliverOptions = {}): Promise<Delivery> {
  const { primary } = options.setup ?? emailSetup();
  if (process.env.NODE_ENV === "test" && !options.transports) {
    testOutbox.push(m);
    return { provider: options.only ?? primary ?? "resend", failures: [] };
  }
  // Local development without a provider: the links are still usable.
  if (!primary && process.env.NODE_ENV === "development") {
    console.log(`[email to ${m.to}]\n${emailText(m)}`);
    return { provider: "resend", failures: [] };
  }
  const sent = await deliver(
    { to: m.to, subject: m.subject, html: emailHtml(m), text: emailText(m), key: m.idempotencyKey },
    options,
  );
  for (const f of sent.failures) console.warn(`[email] ${providerName[f.provider]} failed, sent with ${providerName[sent.provider]}: ${f.error}`);
  return sent;
}

/** One call to the Telegram bot API. */
export async function callTelegram<T = unknown>(method: string, body: Record<string, unknown> = {}): Promise<T> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not set");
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
}

export async function sendTelegram(chatId: string, m: RenderedEvent) {
  // Telegram rejects buttons that point to non-public URLs such as localhost.
  const buttons = m.actions.filter((a) => a.href.startsWith("https://"));
  await callTelegram("sendMessage", {
    chat_id: chatId,
    text: [`<b>${esc(m.title)}</b>`, ...m.lines.map(esc)].join("\n").slice(0, 4000),
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    reply_markup: buttons.length ? { inline_keyboard: [buttons.map((b) => ({ text: b.label, url: b.href }))] } : undefined,
  });
}
