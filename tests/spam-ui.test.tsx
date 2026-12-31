import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { MailboxView } from "@/modules/vault/mailboxes";
import { SiteSpamLine, SpamReport } from "@/modules/vault/ui/spam";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/modules/vault/actions", () => ({ spamCheckAction: async () => null, spamTestAction: async () => null }));

const at = new Date("2026-12-31T08:00:00Z");
const box = (extra: Partial<MailboxView>) => ({ id: "x", address: "info@example.com", canTest: true, spamCheck: null, spamCheckedAt: null, spamTest: null, spamTestAt: null, spamTestState: null, ...extra }) as MailboxView;
const html = (extra: Partial<MailboxView>) => renderToStaticMarkup(<SpamReport box={box(extra)} tz="Africa/Cairo" />);

describe("the spam report of a mailbox", () => {
  it("shows the record to add, the removal link, and what couldn't be checked", () => {
    const page = html({
      spamCheckedAt: at,
      spamCheck: {
        domain: "example.com", ip: "185.221.63.17", sender: null,
        items: [{ key: "spf", tone: "bad", text: "There is no SPF record.", record: { type: "TXT", name: "example.com", value: "v=spf1 mx ip4:185.221.63.17 ~all" } }],
        lists: [{ list: "SpamCop", target: "185.221.63.17", state: "listed", meaning: "People reported spam from it.", link: "https://www.spamcop.net/bl.shtml?185.221.63.17" }, { list: "Spamhaus ZEN", target: "185.221.63.17", state: "unknown" }],
      },
    });
    expect(page).toContain("On a blocklist: SpamCop");
    expect(page).toContain("v=spf1 mx ip4:185.221.63.17 ~all");
    expect(page).toContain('href="https://www.spamcop.net/bl.shtml?185.221.63.17"');
    expect(page).toContain("t check: Spamhaus ZEN");
    expect(page).not.toContain("Not listed anywhere");
  });
  it("shows where the last test landed, or that one is on its way", () => {
    expect(html({})).toBe("");
    const test = { folder: "spam" as const, spf: "pass" as const, dkim: "fail" as const, dmarc: "pass" as const };
    expect(html({ spamTest: test, spamTestAt: at, spamTestState: "done" })).toContain("Spam · DKIM fail");
    expect(html({ spamTest: test, spamTestAt: at, spamTestState: "queued" })).toContain("on its way");
    expect(html({ spamTestState: "failed" })).toContain("The test stopped");
  });
  it("one line for a site", () => {
    expect(renderToStaticMarkup(<SiteSpamLine spam={{ mailboxes: 1, inSpam: 0, checkedAt: at, tone: "ok", text: "Set up well" }} href="/x" tz="Africa/Cairo" />)).toContain("Emails: Set up well");
  });
});
