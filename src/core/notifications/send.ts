import { Resend } from "resend";
import type { RenderedEvent } from "@/core/modules/types";

export const appUrl = (path = "/") => new URL(path, process.env.AUTH_URL ?? "http://localhost:3000").href;

export interface Email {
  to: string;
  subject: string;
  lines: string[];
  actions?: { label: string; href: string }[];
  /** Resend drops a second send with the same key. */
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

/** Without these the app runs, but offers nothing that needs an email. */
export const emailConfigured = () => Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);

export async function sendEmail(m: Email) {
  if (process.env.NODE_ENV === "test") {
    testOutbox.push(m);
    return;
  }
  const { RESEND_API_KEY, EMAIL_FROM } = process.env;
  if (!RESEND_API_KEY || !EMAIL_FROM) {
    // Local development without Resend: the links are still usable.
    if (process.env.NODE_ENV === "development") {
      console.log(`[email to ${m.to}]\n${emailText(m)}`);
      return;
    }
    throw new Error("RESEND_API_KEY or EMAIL_FROM is not set");
  }
  const { error } = await new Resend(RESEND_API_KEY).emails.send(
    { from: EMAIL_FROM, to: m.to, subject: m.subject, html: emailHtml(m), text: emailText(m) },
    m.idempotencyKey ? { idempotencyKey: m.idempotencyKey } : undefined,
  );
  if (error) throw new Error(`Resend: ${error.message}`);
}

export async function sendTelegram(chatId: string, m: RenderedEvent) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not set");
  // Telegram rejects buttons that point to non-public URLs such as localhost.
  const buttons = m.actions.filter((a) => a.href.startsWith("https://"));
  const text = [`<b>${esc(m.title)}</b>`, ...m.lines.map(esc)].join("\n").slice(0, 4000);
  let res: Response;
  try {
    res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        reply_markup: buttons.length ? { inline_keyboard: [buttons.map((b) => ({ text: b.label, url: b.href }))] } : undefined,
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    // Never surface the URL: it contains the bot token.
    throw new Error(`Telegram: ${(err as Error).name}`);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { description?: string } | null;
    throw new Error(`Telegram: ${body?.description ?? `HTTP ${res.status}`}`);
  }
}
