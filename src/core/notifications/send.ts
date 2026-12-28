import type { RenderedEvent } from "@/core/modules/types";
import { telegramApi } from "@/core/telegram/api";
import { emailSetup, providerName } from "./email/config";
import { deliver, type Delivery, type DeliverOptions } from "./email/deliver";
import { type Email, emailHtml, emailText } from "./email/template";

export const appUrl = (path = "/") => new URL(path, process.env.AUTH_URL ?? "http://localhost:3000").href;

export { type Email, emailHtml, emailText };

/** Filled instead of sending when NODE_ENV=test. */
export const testOutbox: Email[] = [];

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const linkHtml = (href: string, label: string) => `<a href="${esc(href)}">${esc(label)}</a>`;
type Pages = NonNullable<RenderedEvent["pages"]>;
/** Each page with its links, then "and 9 more". For Telegram. */
const pageRows = ({ shown, more }: Pages) => [
  ...shown.map((p) => `• ${esc(p.name)}${p.note ? `: ${esc(p.note)}` : ""}\n${[linkHtml(p.open, "Open page"), ...(p.edit ? [linkHtml(p.edit, "Edit in WordPress")] : [])].join(" · ")}`),
  ...(more ? [linkHtml(more.href, `and ${more.count} more`)] : []),
];
/** With the primary provider, or the fallback when that one fails. Throws a `DeliveryError` when nobody could send it. */
export async function sendEmail(m: Email, options: DeliverOptions): Promise<Delivery> {
  const { primary } = emailSetup(options.config);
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

/** Whole rows only: half a tag makes Telegram refuse the message. */
export function telegramText(m: RenderedEvent) {
  let text = `<b>${esc(m.title.slice(0, 500))}</b>`;
  for (const row of [...m.lines.map((l) => esc(l.slice(0, 1000))), ...(m.pages ? pageRows(m.pages) : [])]) {
    if (text.length + row.length < 4000) text += `\n${row}`;
  }
  return text;
}

export async function sendTelegram(token: string, chatId: string, m: RenderedEvent) {
  // Telegram rejects buttons that point to non-public URLs such as localhost.
  const buttons = m.actions.filter((a) => a.href.startsWith("https://"));
  await telegramApi(token)("sendMessage", {
    chat_id: chatId,
    text: telegramText(m),
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    reply_markup: buttons.length ? { inline_keyboard: [buttons.map((b) => ({ text: b.label, url: b.href }))] } : undefined,
  });
}
