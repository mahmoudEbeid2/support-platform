import type { RenderedEvent } from "@/core/modules/types";
import type { NewsCategory } from "../categories";

export type Tone = "critical" | "warning" | "ok" | "info";

export interface Email {
  to: string;
  subject: string;
  /** Above the text. Without it, the subject. */
  title?: string;
  /** The first one is the summary, under the title. */
  lines: string[];
  /** The table: "Since", "28 Dec 10:00". */
  facts?: [label: string, value: string][];
  /** The first one is the button. */
  actions?: { label: string; href: string }[];
  /** Links to the pages it is about. */
  pages?: RenderedEvent["pages"];
  category?: NewsCategory;
  /** The word next to the title: "Critical", "Solved". */
  tone?: Tone;
  workspace?: string;
  /** Why this person got it, in one sentence. */
  why?: string;
  /** Where people choose what they hear about. Not for mail such as an invitation. */
  preferences?: string;
  /** The same key is never sent twice by Resend. For SMTP, `dispatchNotifications` takes care of it. */
  idempotencyKey?: string;
}

/** Mail programs don't know CSS variables, so these repeat the tokens of globals.css. */
const COLORS = { uptime: "#4fd1e8", speed: "#f0508c", renewals: "#9b7bff", content: "#ff8a3d", ok: "#3dd68c", warn: "#f5b544", bad: "#ff5f57", off: "#5e616b" };
const BAR: Record<NewsCategory, string> = {
  uptime: COLORS.uptime, speed: COLORS.speed, renewals: COLORS.renewals, content: COLORS.content, design: COLORS.speed,
  email: COLORS.content, tickets: COLORS.renewals, chat: COLORS.renewals, vault: COLORS.bad, system: COLORS.off,
};
/** Dark enough to read on white. */
const TONES: Record<Tone, { word: string; bar: string | null; text: string; bg: string }> = {
  critical: { word: "Critical", bar: COLORS.bad, text: "#b42318", bg: "#fee4e2" },
  warning: { word: "Warning", bar: COLORS.warn, text: "#8a5300", bg: "#fdf0d0" },
  ok: { word: "Solved", bar: COLORS.ok, text: "#0b6b41", bg: "#d8f7e7" },
  info: { word: "", bar: null, text: "#3f3f46", bg: "#f4f4f5" },
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Only what a browser should open. */
const url = (href: string) => (/^(https?|mailto):/i.test(href) ? esc(href) : "#");

const LETTER = /\p{L}/u;
/** By the first letter, as a browser does with dir="auto". Outlook doesn't know that one. */
export const dirOf = (text: string) => (/[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(text.match(LETTER)?.[0] ?? "") ? "rtl" : "ltr");
const dir = (text: string) => (dirOf(text) === "rtl" ? ' dir="rtl" align="right"' : ' dir="ltr" align="left"');

const FONT = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Tahoma,Arial,sans-serif";
const cell = (style: string, content: string, extra = "", cls = "") => `<tr><td${extra}${cls && ` class="${cls}"`} style="${FONT};${style}">${content}</td></tr>`;
const table = (rows: string, extra = "") => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"${extra}>${rows}</table>`;
const link = (href: string, label: string) => `<a href="${url(href)}" class="link" style="color:#5b3fd6;text-decoration:underline">${esc(label)}</a>`;

function pagesHtml({ shown, more }: NonNullable<Email["pages"]>) {
  const rows = shown.map((p) => cell("padding:10px 0;border-top:1px solid #e4e4e7;font-size:14px;line-height:21px;color:#18181b;word-break:break-word",
    `<strong>${esc(p.name)}</strong>${p.note ? `<br><span class="muted" style="color:#52525b">${esc(p.note)}</span>` : ""}<br>${[link(p.open, "Open page"), ...(p.edit ? [link(p.edit, "Edit in WordPress")] : [])].join(" &nbsp;·&nbsp; ")}`, "", "line text"));
  if (more) rows.push(cell("padding:10px 0;border-top:1px solid #e4e4e7;font-size:14px", link(more.href, `and ${more.count} more`), "", "line"));
  return cell("padding:20px 32px 0", `<p class="muted" style="margin:0 0 8px;font-size:13px;color:#52525b">Pages</p>${table(rows.join(""))}`, "", "pad");
}

/** Tables and inline styles: Outlook knows nothing else. The colors are fine in dark mode, also where a mail program turns them around by itself. */
export function emailHtml(m: Email) {
  const title = m.title ?? m.subject;
  const tone = TONES[m.tone ?? "info"];
  const [summary, ...rest] = m.lines;
  const workspace = m.workspace || "Support";
  const [main, ...others] = m.actions ?? [];
  const body = [
    cell("padding:28px 32px 0", table(`<tr><td width="32" height="32" align="center" bgcolor="${COLORS.renewals}" style="${FONT};width:32px;height:32px;border-radius:8px;background-color:${COLORS.renewals};color:#050506;font-size:16px;font-weight:700">${esc([...workspace][0]!.toUpperCase())}</td><td class="text" style="${FONT};padding-left:10px;font-size:15px;font-weight:600;color:#18181b">${esc(workspace)}</td></tr>`), "", "pad"),
    ...(tone.word ? [cell("padding:24px 32px 0", `<span style="display:inline-block;padding:3px 10px;border-radius:10px;background-color:${tone.bg};color:${tone.text};font-size:12px;font-weight:600">${tone.word}</span>`, "", "pad")] : []),
    cell(`padding:${tone.word ? 10 : 24}px 32px 0;font-size:21px;line-height:29px;font-weight:700;color:#18181b;word-break:break-word`, esc(title), dir(title), "pad text"),
    ...(summary ? [cell("padding:8px 32px 0;font-size:15px;line-height:23px;color:#3f3f46;word-break:break-word", esc(summary), dir(summary), "pad soft")] : []),
    ...(m.facts?.length ? [cell("padding:20px 32px 0", table(m.facts.map(([label, value]) => `<tr><td class="line muted" width="34%" valign="top" style="${FONT};padding:9px 12px 9px 0;border-top:1px solid #e4e4e7;font-size:13px;line-height:20px;color:#52525b">${esc(label)}</td><td class="line text" valign="top"${dir(value)} style="${FONT};padding:9px 0;border-top:1px solid #e4e4e7;font-size:14px;line-height:20px;color:#18181b;word-break:break-word">${/^https?:\/\/\S+$/.test(value) ? link(value, value) : esc(value)}</td></tr>`).join("")), "", "pad")] : []),
    ...rest.map((l) => cell("padding:12px 32px 0;font-size:14px;line-height:22px;color:#3f3f46;word-break:break-word", esc(l), dir(l), "pad soft")),
    ...(m.pages ? [pagesHtml(m.pages)] : []),
    ...(main ? [cell("padding:24px 32px 0", `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${COLORS.renewals}" style="border-radius:8px;background-color:${COLORS.renewals}"><a href="${url(main.href)}" style="${FONT};display:inline-block;padding:12px 22px;font-size:15px;font-weight:600;color:#050506;text-decoration:none">${esc(main.label)}</a></td></tr></table>`, "", "pad")] : []),
    ...(others.length ? [cell("padding:14px 32px 0;font-size:14px;line-height:22px;color:#52525b", others.map((a) => link(a.href, a.label)).join(" &nbsp;·&nbsp; "), "", "pad muted")] : []),
    cell("padding:28px 32px 28px", table(cell("padding:16px 0 0;border-top:1px solid #e4e4e7;font-size:12px;line-height:19px;color:#63636b", [m.why && esc(m.why), [m.preferences && link(m.preferences, "Choose what you hear about"), esc(workspace)].filter(Boolean).join(" &nbsp;·&nbsp; ")].filter(Boolean).join("<br>"), "", "line muted")), "", "pad"),
  ].join("\n");
  // Two colors: what it is about, and how bad it is.
  const about = m.category ? BAR[m.category] : COLORS.renewals;
  const bar = `<tr><td height="6" bgcolor="${about}" width="70%" style="height:6px;font-size:0;line-height:0;background-color:${about}">&nbsp;</td><td height="6" bgcolor="${tone.bar ?? about}" width="30%" style="height:6px;font-size:0;line-height:0;background-color:${tone.bar ?? about}">&nbsp;</td></tr>`;
  return `<!doctype html>
<html lang="${dirOf(title) === "rtl" ? "ar" : "en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${esc(m.subject)}</title>
<style>
:root{color-scheme:light dark;supported-color-schemes:light dark}
@media (max-width:620px){.pad{padding-left:20px!important;padding-right:20px!important}}
@media (prefers-color-scheme:dark){.page{background-color:#050506!important}.card{background-color:#141519!important}.text{color:#f1f1f3!important}.soft{color:#b4b7bf!important}.muted{color:#9a9ea7!important}.line{border-color:#2a2c33!important}.link{color:#b9a4ff!important}}
</style></head>
<body class="page" style="margin:0;padding:0;background-color:#f4f4f5">
<div style="display:none;max-height:0;overflow:hidden">${esc((summary ?? "").slice(0, 140))}</div>
<table role="presentation" class="page" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f4f4f5" style="background-color:#f4f4f5"><tr><td align="center" style="padding:24px 12px">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" class="card" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="max-width:600px;background-color:#ffffff;border-radius:12px;overflow:hidden">
<tr><td>${table(bar)}</td></tr>
${body}
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body></html>`;
}

export const pageTexts = ({ shown, more }: NonNullable<Email["pages"]>) => [
  ...shown.map((p) => `- ${p.name}${p.note ? `: ${p.note}` : ""}\n  Open page: ${p.open}${p.edit ? `\n  Edit in WordPress: ${p.edit}` : ""}`),
  ...(more ? [`and ${more.count} more: ${more.href}`] : []),
];

export function emailText(m: Email) {
  const [summary, ...rest] = m.lines;
  const tone = TONES[m.tone ?? "info"].word;
  const parts = [
    [`${tone && `${tone}: `}${m.title ?? m.subject}`], summary ? [summary] : [], (m.facts ?? []).map(([label, value]) => `${label}: ${value}`), rest, m.pages ? pageTexts(m.pages) : [],
    (m.actions ?? []).map((a) => `${a.label}: ${a.href}`), ["--", ...(m.why ? [m.why] : []), ...(m.preferences ? [`Choose what you hear about: ${m.preferences}`] : []), m.workspace || "Support"],
  ];
  return parts.filter((p) => p.length).map((p) => p.join("\n")).join("\n\n");
}
