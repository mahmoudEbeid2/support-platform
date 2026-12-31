import { type AddressInfo, createServer, type Server } from "node:net";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { db } from "@/core/db/client";
import { deliveryLog } from "@/core/events/schema";
import type { EmailProvider, MailConfig } from "@/core/notifications/email/config";
import { explain } from "@/core/notifications/email/explain";
import { EmailError, type ReadyEmail } from "@/core/notifications/email/providers";
import { dispatchNotifications, realSenders, sendDirectEmail, sendTestAlert, sendTestEmail, sendTestTelegram } from "@/core/notifications/service";
import { parseKey } from "@/core/secrets/crypto";
import { rotateSecrets } from "@/core/secrets/rotate";
import { workspaceSecrets } from "@/core/secrets/schema";
import { CACHE_MS, emailConfigured, emailSettings, mailConfig, removeSecret, saveProvider, saveTelegram, setPrimary, telegramSettings, telegramToken, telegramTokens } from "@/core/settings/sending";
import { workspaceSettings } from "@/core/workspaces/schema";
import { setupWorkspace } from "./helpers";

const SMTP_PW = "fake-smtp-pass-1", API_KEY = "fake-resend-key-1", TOKEN = `1234:${"fake-token-".repeat(3)}`;
const yes = { confirmed: true };
const smtp = (extra = {}) => ({ host: "mail.example.com", port: "465", security: "ssl", username: "ops@example.com", fromName: "Support, team", fromAddress: "ops@example.com", replyTo: "", secret: SMTP_PW, ...extra });
const resend = (extra = {}) => ({ fromName: "", fromAddress: "hi@example.com", replyTo: "help@example.com", secret: API_KEY, ...extra });

let ws: Awaited<ReturnType<typeof setupWorkspace>>;
beforeEach(async () => {
  for (const name of ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM", "SMTP_SECURE", "RESEND_API_KEY", "EMAIL_FROM", "EMAIL_PROVIDER", "TELEGRAM_BOT_TOKEN"]) vi.stubEnv(name, "");
  ws = await setupWorkspace();
});
afterEach(async () => {
  // Other tests in this database ask whether any workspace can send emails.
  await db.delete(workspaceSecrets).where(eq(workspaceSecrets.workspaceId, id()));
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
const owner = () => ws.owner.ctx;
const id = () => ws.workspace.id;
const message = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);

/** Remembers what each provider got, and fails when asked. */
function fakes(fail: Partial<Record<EmailProvider, string>> = {}) {
  const got: { by: EmailProvider; mail: ReadyEmail; config: MailConfig }[] = [];
  const make = (by: EmailProvider) => async (mail: ReadyEmail, config: MailConfig) => {
    got.push({ by, mail, config });
    if (fail[by]) throw new EmailError("provider", fail[by]);
  };
  return { got, transports: { smtp: make("smtp"), resend: make("resend") } };
}

describe("the secrets", () => {
  it("are closed in the database, and never come back or into the log", async () => {
    await saveProvider(owner(), "smtp", smtp(), yes);
    await saveProvider(owner(), "resend", resend(), yes);
    await saveTelegram(owner(), { secret: TOKEN, chatId: "-100123" }, yes);
    await saveProvider(owner(), "smtp", smtp({ secret: "fake-smtp-pass-2", port: "587", security: "starttls" }), yes);
    const rows = await db.select().from(workspaceSecrets).where(eq(workspaceSecrets.workspaceId, id()));
    expect(rows.map((r) => r.name).sort()).toEqual(["resend_api_key", "smtp_password", "telegram_bot_token"]);
    for (const r of rows) expect(r.valueEnc).toMatch(/^v1\./);
    const settings = await db.select().from(workspaceSettings).where(eq(workspaceSettings.workspaceId, id()));
    const log = await db.select().from(activityLog).where(eq(activityLog.workspaceId, id())).orderBy(activityLog.createdAt);
    const pages = [await emailSettings(owner()), await telegramSettings(owner())];
    const everything = JSON.stringify([rows, settings, log, pages]);
    for (const s of [SMTP_PW, "fake-smtp-pass-2", API_KEY, TOKEN]) expect(everything).not.toContain(s);
    // The page doesn't even get the closed value.
    expect(JSON.stringify(pages)).not.toContain("v1.");
    expect(pages[0]).toMatchObject({ smtp: { secret: { source: "dashboard", broken: false, changedAt: expect.any(Date) } } });
    expect(log.filter((l) => l.action === "settings.email").at(-1)!.data).toEqual({ smtpPort: { from: "465", to: "587" }, smtpSecurity: { from: "ssl", to: "starttls" }, smtpPassword: "changed" });
    expect(await mailConfig(id())).toMatchObject({ smtp: { password: "fake-smtp-pass-2" }, resend: { apiKey: API_KEY } });
  });

  it("stay when the field is left empty, and go when they are removed", async () => {
    await saveProvider(owner(), "smtp", smtp(), yes);
    await saveProvider(owner(), "smtp", smtp({ secret: "", port: "587" }), yes);
    expect((await mailConfig(id())).smtp).toMatchObject({ password: SMTP_PW, port: "587" });
    await removeSecret(owner(), "smtp_password", yes);
    expect(await emailSettings(owner())).toMatchObject({ primary: null, smtp: { missing: ["Password"], secret: { source: null } } });
  });

  it("get the new key with vault:rotate", async () => {
    await saveProvider(owner(), "resend", resend(), yes);
    const key = parseKey(process.env.VAULT_KEY), next = Buffer.alloc(32, 9);
    expect((await rotateSecrets(key, next)).map((r) => r.place)).toContain("workspace_secrets.value_enc");
    // Until the server has the new key it can't be opened, and that is said.
    vi.stubEnv("RESEND_API_KEY", "fake-env-key");
    expect(await emailSettings(owner())).toMatchObject({ primary: null, resend: { missing: ["API key"], secret: { broken: true } } });
    vi.stubEnv("VAULT_KEY", next.toString("base64"));
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + CACHE_MS + 1 });
    expect((await mailConfig(id())).resend.apiKey).toBe(API_KEY);
    await rotateSecrets(next, key);
  });

  it("can't be saved without VAULT_KEY, everything else can", async () => {
    vi.stubEnv("VAULT_KEY", "");
    expect(await message(saveProvider(owner(), "smtp", smtp(), yes))).toContain("isn't set up");
    expect((await emailSettings(owner())).smtp.fields.host.value).toBe("");
    await saveProvider(owner(), "smtp", smtp({ secret: "" }), yes);
    expect(await emailSettings(owner())).toMatchObject({ locked: expect.stringContaining("VAULT_KEY"), smtp: { fields: { host: { value: "mail.example.com" } } } });
  });

  it("only go to the server they were typed for", async () => {
    await saveProvider(owner(), "smtp", smtp(), yes);
    expect(await message(saveProvider(owner(), "smtp", smtp({ host: "evil.example.net", secret: "" }), yes))).toContain("The saved password is for mail.example.com");
    expect((await mailConfig(id())).smtp.host).toBe("mail.example.com");
    await saveProvider(owner(), "smtp", smtp({ host: "new.example.com", secret: "fake-smtp-pass-3" }), yes);
    expect((await mailConfig(id())).smtp).toMatchObject({ host: "new.example.com", password: "fake-smtp-pass-3" });
    // Taking the own one away would send the one of the env to the other host.
    vi.stubEnv("SMTP_HOST", "env.example.com");
    vi.stubEnv("SMTP_PASSWORD", "fake-env-pass");
    expect(await message(removeSecret(owner(), "smtp_password", yes))).toContain("for env.example.com");
    expect((await mailConfig(id())).smtp.password).toBe("fake-smtp-pass-3");
  });
});

describe("who may change them", () => {
  it("only with the permission, and after typing the own password", async () => {
    const no = { confirmed: false };
    for (const p of [saveProvider(owner(), "smtp", smtp(), no), saveProvider(owner(), "resend", resend(), no), setPrimary(owner(), "smtp", no), removeSecret(owner(), "smtp_password", no), saveTelegram(owner(), { chatId: "" }, no)]) {
      await expect(p).rejects.toMatchObject({ name: "ConfirmError" });
    }
    const dev = (await ws.add("developer")).ctx;
    for (const p of [emailSettings(dev), telegramSettings(dev), saveProvider(dev, "smtp", smtp(), yes), sendTestEmail(dev, "smtp", "a@example.com"), sendTestTelegram(dev)]) expect(await message(p)).toContain("don't have permission");
    expect(await message(emailSettings((await ws.add("admin")).ctx))).toBe("ok");
    expect(await db.$count(workspaceSecrets, eq(workspaceSecrets.workspaceId, id()))).toBe(0);
  });

  it.each([
    [smtp({ host: "https://mail.example.com" }), "without https"], [smtp({ port: "70000" }), "1 to 65535"], [smtp({ fromAddress: "nobody" }), "email address"],
    [smtp({ fromName: "a\nBcc: x@example.com" }), "Leave out"], [smtp({ fromName: "x <y@example.com>" }), "Leave out"], [smtp({ secret: "two\nlines" }), "one line"],
  ])("refuses wrong values: %#", async (input, words) => expect(await message(saveProvider(owner(), "smtp", input, yes))).toContain(words));
});

describe("dashboard or env", () => {
  it("the dashboard wins for each field, and says where it comes from", async () => {
    for (const [k, v] of Object.entries({ SMTP_HOST: "mail.example.com", SMTP_PORT: "587", SMTP_USER: "env-user", SMTP_PASSWORD: "fake-env-pass", EMAIL_FROM: "Env <env@example.com>" })) vi.stubEnv(k, v);
    await saveProvider(owner(), "smtp", { ...smtp(), host: "", port: "465", security: "", username: "", fromName: "", secret: "" }, yes);
    expect((await mailConfig(id())).smtp).toEqual({ host: "mail.example.com", port: "465", security: "", username: "env-user", password: "fake-env-pass", fromName: "Env", fromAddress: "ops@example.com", replyTo: "" });
    const { smtp: view } = await emailSettings(owner());
    expect(view.fields).toMatchObject({ port: { source: "dashboard", value: "465", env: "587" }, username: { source: "env", value: "", env: "env-user" }, replyTo: { source: null } });
    expect(view.secret.source).toBe("env");
    expect(JSON.stringify(view)).not.toContain("fake-env-pass");
    // Another workspace still has only the env.
    expect((await mailConfig((await setupWorkspace()).workspace.id)).smtp.port).toBe("587");
  });

  it("Telegram too", async () => {
    expect(await telegramToken(id())).toBe("");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "fake-env-token");
    expect(await telegramToken(id())).toBe("fake-env-token");
    await saveTelegram(owner(), { secret: TOKEN, chatId: "-100123" }, yes);
    expect(await telegramToken(id())).toBe(TOKEN);
    expect(await telegramTokens()).toEqual(expect.arrayContaining(["fake-env-token", TOKEN]));
    expect(await telegramSettings(owner())).toMatchObject({ chatId: "-100123", ready: true, secret: { source: "dashboard" } });
    expect(await message(saveTelegram(owner(), { secret: "nonsense", chatId: "" }, yes))).toContain("doesn't look like a bot token");
    await removeSecret(owner(), "telegram_bot_token", yes);
    expect(await telegramToken(id())).toBe("fake-env-token");
  });

  it("a change works at once here, and in the worker after a few seconds", async () => {
    expect(await emailConfigured(id())).toBe(false);
    await saveProvider(owner(), "resend", resend(), yes);
    expect(await emailConfigured(id())).toBe(true);
    // As if another process had saved it.
    await db.update(workspaceSettings).set({ data: { resend: { fromAddress: "other@example.com" } } }).where(and(eq(workspaceSettings.workspaceId, id()), eq(workspaceSettings.namespace, "email")));
    expect((await mailConfig(id())).resend.fromAddress).toBe("hi@example.com");
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + CACHE_MS + 1 });
    expect((await mailConfig(id())).resend.fromAddress).toBe("other@example.com");
  });
});

describe("sending with them", () => {
  beforeEach(async () => {
    await saveProvider(owner(), "smtp", smtp({ replyTo: "help@example.com" }), yes);
    await saveProvider(owner(), "resend", resend(), yes);
    await setPrimary(owner(), "smtp", yes);
  });

  it("the other one takes over, also for invitations and links", async () => {
    const f = fakes({ smtp: "Invalid login: 535 5.7.8 bad" });
    await sendDirectEmail(id(), "invitation", { to: "new@example.com", subject: "Hi", lines: [] }, { transports: f.transports });
    expect(f.got).toMatchObject([
      { by: "smtp", mail: { from: '"Support, team" <ops@example.com>', replyTo: "help@example.com" }, config: { smtp: { host: "mail.example.com", password: SMTP_PW } } },
      { by: "resend", mail: { from: "hi@example.com" }, config: { resend: { apiKey: API_KEY } } },
    ]);
    expect(await emailSettings(owner())).toMatchObject({
      primary: "smtp", fallback: "resend",
      smtp: { failing: true, failed: { sentWith: "resend", plain: "The username or password is wrong." } }, resend: { failing: false, sentAt: expect.any(Date) },
    });
  });

  it("the worker uses them for alerts", async () => {
    const f = fakes({ smtp: "connect ECONNREFUSED 127.0.0.1:465" });
    await sendTestAlert(owner());
    while (await dispatchNotifications({ telegram: async () => {}, push: async () => {}, email: (to, m, key, o, mail) => realSenders.email(to, m, key, { ...o, transports: f.transports }, mail) }));
    expect(f.got.filter((g) => g.mail.to === owner().email).map((g) => g.by)).toEqual(["smtp", "resend"]);
  });

  it("a test uses one provider, says what went wrong, and has a limit", async () => {
    const good = fakes();
    expect(await sendTestEmail(owner(), "resend", " Me@Example.com ", good.transports)).toContain("Resend accepted the email to me@example.com");
    expect(good.got.map((g) => g.by)).toEqual(["resend"]);
    const bad = fakes({ smtp: `Invalid login: 535 refused ${SMTP_PW}` });
    const said = await message(sendTestEmail(owner(), "smtp", "me@example.com", bad.transports));
    expect(said).toBe("The username or password is wrong. It said: “Invalid login: 535 refused [hidden]”");
    expect(bad.got).toHaveLength(1);
    expect(await message(sendTestEmail(owner(), "smtp", "nobody", bad.transports))).not.toBe("ok");
    await db.insert(deliveryLog).values(Array.from({ length: 18 }, () => ({ workspaceId: id(), channel: "email" as const, recipient: "x@example.com", about: "test", status: "sent" as const })));
    expect(await message(sendTestEmail(owner(), "resend", "me@example.com", good.transports))).toContain("20 tests");
  });

  it("a test of the group says what Telegram said", async () => {
    expect(await message(sendTestTelegram(owner()))).toBe("Save a bot token first.");
    await saveTelegram(owner(), { secret: TOKEN, chatId: "-100123" }, yes);
    const send = vi.fn(async () => {});
    await sendTestTelegram(owner(), send);
    expect(send).toHaveBeenCalledWith("-100123", expect.anything(), TOKEN);
    expect(await message(sendTestTelegram(owner(), async () => { throw new Error("Telegram: Bad Request: chat not found"); }))).toBe("The bot can't find that chat. Add the bot to the group first, then check the ID. It said: “Bad Request: chat not found”");
    expect(await telegramSettings(owner())).toMatchObject({ failing: true, failed: { plain: expect.stringContaining("Add the bot") } });
  });

  it("the real SMTP client explains real failures", async () => {
    const listen = async (s: Server) => {
      await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
      return String((s.address() as AddressInfo).port);
    };
    const test = async (port: string, security: string) => {
      await saveProvider(owner(), "smtp", smtp({ host: "127.0.0.1", port, security }), yes);
      return message(sendTestEmail(owner(), "smtp", "me@example.com", undefined));
    };
    vi.stubEnv("NODE_ENV", "production");
    // Speaks SMTP in the open, and refuses the password.
    const server = createServer((c) => {
      c.on("error", () => undefined).write("220 test\r\n");
      c.on("data", (d) => void c.write(/^EHLO/.test(String(d)) ? "250-test\r\n250 AUTH PLAIN\r\n" : "535 5.7.8 no\r\n"));
    });
    const port = await listen(server);
    expect(await test(port, "none")).toContain("The username or password is wrong.");
    expect(await test(port, "ssl")).toContain(`The security doesn't fit port ${port}`);
    server.close();
    expect(await test("1", "none")).toContain("doesn't accept connections on port 1");
  });
});

it.each([
  ["smtp", "Invalid login: 535-5.7.8 Username and Password not accepted", "password is wrong. Google needs an App Password"],
  ["smtp", "Invalid login: 534-5.7.9 Application-specific password required", "wants an App Password"],
  ["smtp", "Invalid login: 535 5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Tenant", "Authenticated SMTP"],
  ["smtp", "Connection timeout", "probably blocked"], ["smtp", "connect ETIMEDOUT 1.2.3.4:465", "probably blocked"],
  ["smtp", "getaddrinfo ENOTFOUND smtp.gmail.com", "no server called smtp.gmail.com"],
  ["smtp", "Hostname/IP does not match certificate's altnames", "isn't for smtp.gmail.com"], ["smtp", "self-signed certificate", "can't be trusted"],
  ["smtp", "Mail command failed: 553 5.7.1 Sender address rejected: not owned by user", "send as me@example.com"],
  ["smtp", "Can't send mail - all recipients were rejected: 550 5.1.1 User unknown", "Check that address"],
  ["smtp", "554 5.7.1 Relay access denied", "to other domains"],
  ["resend", "API key is invalid (401)", "API key is wrong"], ["resend", "The example.com domain is not verified. Please, add and verify your domain (403)", "isn't verified"],
  ["resend", "You can only send testing emails to your own email address (you@example.com). To send emails to other recipients, please verify a domain (403)", "own Resend account"],
  ["resend", "Too many requests (429)", "Too many emails"],
  ["telegram", "Telegram: Unauthorized", "token is wrong"], ["telegram", "Telegram: Not Found", "token is wrong"], ["telegram", "Telegram: Forbidden: bot was kicked from the group chat", "any more"],
] as const)("%s: %s", (by, error, words) => expect(explain(by, error, { host: "smtp.gmail.com", port: "587", from: "me@example.com" })).toContain(words));

it("says nothing it doesn't know", () => expect(explain("smtp", "something new")).toBeNull());
