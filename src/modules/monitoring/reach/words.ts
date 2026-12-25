// Pure data and text: the browser uses it too.
export type PlaceState = "up" | "down" | "unknown";
export interface Place {
  /** "Germany, Nuremberg" */
  name: string;
  state: PlaceState;
  ms: number | null;
  /** The address the site had there. */
  ip: string | null;
  /** "HTTP 200", "Timed out" */
  note: string;
}
/** `off`: turned off in the settings. `failed`: the service didn't answer us. */
export type ExternalState = "done" | "off" | "failed";
export type Verdict = "up" | "partly" | "down" | "unsure";
export interface ReachResult {
  verdict: Verdict;
  host: string;
  /** From our server. `blocked` answers, but refuses us. */
  ours: { state: "up" | "blocked" | "down" | "unsure"; note: string; ms: number | null };
  external: { state: ExternalState; places: Place[] };
  /** The addresses the site has now. */
  ips: string[];
}

export const VERDICTS: Record<Verdict, { title: string; tone: "ok" | "warn" | "bad" | "off" }> = {
  up: { title: "No, it works", tone: "ok" },
  partly: { title: "Only in some places", tone: "warn" },
  down: { title: "Yes, it is down", tone: "bad" },
  unsure: { title: "We can't tell", tone: "off" },
};

/** Where it works, out of the places that gave a clear answer. Our own server is one of them. */
export function counts({ ours, external }: Pick<ReachResult, "ours" | "external">) {
  const clear = external.places.filter((p) => p.state !== "unknown");
  const we = ours.state === "unsure" ? 0 : 1;
  return { up: clear.filter((p) => p.state === "up").length + (ours.state === "up" || ours.state === "blocked" ? 1 : 0), all: clear.length + we };
}

export function verdictOf(r: Pick<ReachResult, "ours" | "external">): Verdict {
  const { up, all } = counts(r);
  if (!all) return "unsure";
  // One place of many fails now and then for reasons of its own.
  const down = all - up;
  if (!down || (all >= 5 && down === 1 && r.ours.state !== "down")) return "up";
  return up ? "partly" : "down";
}

/** One line, for the history and the ticket. */
export function resultLine(r: ReachResult) {
  const { up, all } = counts(r);
  const from = r.external.places.length ? `works from ${up} of ${all} places` : r.ours.state === "up" ? "works from our server" : r.ours.state === "blocked" ? "answers our server, but blocks it" : r.ours.state === "down" ? `doesn't work from our server: ${r.ours.note}` : "our own network had a problem";
  return `${VERDICTS[r.verdict].title}: ${from}`;
}

export const LANGS = { ar: "العربية", en: "English", tr: "Türkçe" } as const;
export type Lang = keyof typeof LANGS;
export const FLUSH = { windows: "ipconfig /flushdns", mac: "sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder" };

/** For whoever said that it is down, when it works. */
export function replyText(lang: Lang, r: ReachResult) {
  const { up } = counts(r);
  const { host, ips } = r;
  const many = up > 1;
  // The short ones are enough to compare. Each on its own line, or Arabic text around them mixes them up.
  const v4 = ips.filter((ip) => ip.includes("."));
  const list = (v4.length ? v4 : ips).slice(0, 4).map((ip) => `\n   ${ip}`).join("");
  const steps = (lines: (string | false)[]) => lines.filter(Boolean).map((l, i) => `${i + 1}. ${l}`).join("\n");
  if (lang === "ar") {
    return `أهلًا، فحصنا ${host} دلوقتي وهو شغال${many ? ` من ${up} أماكن مختلفة` : " من السيرفر بتاعنا"}. غالبًا المشكلة من الجهاز أو الشبكة عندك. جرّب الخطوات دي بالترتيب:\n\n${steps([
      "افتح الموقع من نافذة خاصة (Incognito).",
      "افتحه من الموبايل على بيانات الموبايل، من غير Wi-Fi.",
      `امسح الـ DNS المحفوظ على الجهاز:\n   على Windows، من Command Prompt:\n   ${FLUSH.windows}\n   على Mac، من Terminal:\n   ${FLUSH.mac}`,
      list && `اكتب الأمر ده:\n   nslookup ${host}\n   المفروض يظهر واحد من دول:${list}`,
    ])}\n\nلو لسه مش بيفتح، ابعتلنا صورة من الشاشة ونتيجة آخر أمر.`;
  }
  if (lang === "tr") {
    return `Merhaba, ${host} adresini şimdi kontrol ettik, site ${many ? `${up} farklı noktadan` : "sunucumuzdan"} açılıyor. Sorun büyük olasılıkla cihazınızda veya ağınızda. Lütfen şu adımları sırayla deneyin:\n\n${steps([
      "Siteyi gizli pencerede (Incognito) açın.",
      "Wi-Fi'yi kapatıp telefonunuzun mobil verisiyle açın.",
      `Cihazınızdaki DNS önbelleğini temizleyin:\n   Windows (Komut İstemi):\n   ${FLUSH.windows}\n   Mac (Terminal):\n   ${FLUSH.mac}`,
      list && `Şu komutu çalıştırın:\n   nslookup ${host}\n   Şu adreslerden biri görünmeli:${list}`,
    ])}\n\nSite hâlâ açılmıyorsa bize bir ekran görüntüsü ve son komutun sonucunu gönderin.`;
  }
  return `Hi, we checked ${host} just now and it works ${many ? `from ${up} different places` : "from our server"}. The problem is most likely on your device or your network. Please try these steps in order:\n\n${steps([
    "Open the site in a private (incognito) window.",
    "Open it on your phone with mobile data, with Wi-Fi off.",
    `Clear the DNS that your computer saved:\n   Windows (in Command Prompt):\n   ${FLUSH.windows}\n   Mac (in Terminal):\n   ${FLUSH.mac}`,
    list && `Run this command:\n   nslookup ${host}\n   It should show one of these:${list}`,
  ])}\n\nIf it still doesn't open, send us a screenshot and the result of the last command.`;
}
