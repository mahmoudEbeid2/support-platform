import { SECURITY_LABELS } from "./constants";
import type { MailboxView } from "./mailboxes";

export type MailSettings = Pick<MailboxView, "address" | "username" | "incomingType" | "incomingHost" | "incomingPort" | "incomingSecurity" | "outgoingHost" | "outgoingPort" | "outgoingSecurity" | "webmailUrl">;
export const SETUP_LANGUAGES = { en: "English", ar: "العربية", tr: "Türkçe" } as const;
export type SetupLanguage = keyof typeof SETUP_LANGUAGES;

const WORDS: Record<SetupLanguage, { title: string; address: string; username: string; password: string; ask: string; incoming: string; outgoing: string; port: string; webmail: string; same: string }> = {
  en: { title: "How to add this email to your phone or computer", address: "Email", username: "Username", password: "Password", ask: "we send it to you separately", incoming: "Incoming server", outgoing: "Outgoing server (SMTP)", port: "port", webmail: "Or open it in the browser", same: "The outgoing server needs the same username and password." },
  ar: { title: "طريقة إضافة الإيميل على الموبايل أو الكمبيوتر", address: "الإيميل", username: "اسم المستخدم", password: "كلمة المرور", ask: "سنرسلها لك بشكل منفصل", incoming: "خادم البريد الوارد", outgoing: "خادم البريد الصادر (SMTP)", port: "المنفذ", webmail: "أو افتحه من المتصفح", same: "خادم البريد الصادر يحتاج نفس اسم المستخدم وكلمة المرور." },
  tr: { title: "Bu e-postayı telefonunuza veya bilgisayarınıza ekleme", address: "E-posta", username: "Kullanıcı adı", password: "Şifre", ask: "size ayrıca göndereceğiz", incoming: "Gelen posta sunucusu", outgoing: "Giden posta sunucusu (SMTP)", port: "port", webmail: "Ya da tarayıcıda açın", same: "Giden posta sunucusu aynı kullanıcı adını ve şifreyi kullanır." },
};

/** To send to a client. Never has the password in it. */
export function setupText(m: MailSettings, language: SetupLanguage) {
  const w = WORDS[language];
  const server = (host: string, port: number, security: MailSettings["incomingSecurity"]) => `${host || "–"}, ${w.port} ${port}${security === "none" ? "" : `, ${SECURITY_LABELS[security]}`}`;
  return [
    w.title, "",
    `${w.address}: ${m.address}`,
    `${w.username}: ${m.username}`,
    `${w.password}: ${w.ask}`,
    `${w.incoming} (${m.incomingType.toUpperCase()}): ${server(m.incomingHost, m.incomingPort, m.incomingSecurity)}`,
    `${w.outgoing}: ${server(m.outgoingHost, m.outgoingPort, m.outgoingSecurity)}`,
    w.same,
    ...(m.webmailUrl ? ["", `${w.webmail}: ${m.webmailUrl}`] : []),
  ].join("\n");
}
