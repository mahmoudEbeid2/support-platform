import { createServer as createHttp, type Server as HttpServer } from "node:http";
import { type AddressInfo, createServer as createTcp, type Server } from "node:net";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/core/db/client";
import { deliveryLog, notifications } from "@/core/events/schema";
import { type EmailProvider, emailSetup, fromEnv, hideSecrets, missingSettings, senderOf } from "@/core/notifications/email/config";
import { deliver } from "@/core/notifications/email/deliver";
import { EmailError, type FailureKind, type ReadyEmail, realTransports, resendFailure, smtpFailure } from "@/core/notifications/email/providers";
import { dispatchNotifications, realSenders, recentNotifications, sendTestAlert, type Senders } from "@/core/notifications/service";
import { emailConfigured, emailSettings, setPrimary } from "@/core/settings/sending";
import { updateWorkspaceSettings } from "@/core/settings/service";
import { inviteUser } from "@/core/users/service";
import { setupWorkspace, unique } from "./helpers";

// Generated, so nothing that looks like a real password lives in the repo.
const PASS = unique("pw");
const RESEND = { EMAIL_FROM: "Support <support@support.test>", RESEND_API_KEY: "none" };
const SMTP = { EMAIL_FROM: "Support <support@support.test>", SMTP_HOST: "127.0.0.1", SMTP_PORT: "2525", SMTP_USER: "user", SMTP_PASSWORD: PASS };
const setEnv = (env: Record<string, string>) => Object.entries(env).forEach(([k, v]) => vi.stubEnv(k, v));
afterEach(() => void vi.unstubAllEnvs());

describe("which providers are used", () => {
  it.each([
    [{}, null, null],
    [RESEND, "resend", null],
    [SMTP, "smtp", null],
    [{ ...RESEND, ...SMTP }, "resend", "smtp"],
    [{ ...RESEND, ...SMTP, EMAIL_PROVIDER: "smtp" }, "smtp", "resend"],
    [{ ...RESEND, ...SMTP, EMAIL_FROM: "" }, null, null],
    [{ ...SMTP, SMTP_PASSWORD: "" }, null, null],
    [{ ...RESEND, SMTP_HOST: "mail.example.com" }, "resend", null],
    // The chosen one isn't ready, so the other one works instead of nothing.
    [{ ...RESEND, EMAIL_PROVIDER: "smtp" }, "resend", null],
  ])("%#", (env, primary, fallback) => expect(emailSetup(fromEnv(env))).toMatchObject({ primary, fallback }));

  it("says when EMAIL_PROVIDER can't be followed", () => {
    expect(emailSetup(fromEnv({ ...RESEND, EMAIL_PROVIDER: "smtp" })).ignored).toBe("smtp");
    expect(emailSetup(fromEnv({ ...RESEND, EMAIL_PROVIDER: "resend" })).ignored).toBeNull();
  });

  it("email counts as configured with either of them", async () => {
    setEnv({ RESEND_API_KEY: "", EMAIL_FROM: "" });
    expect(await emailConfigured()).toBe(false);
    setEnv(SMTP);
    expect(await emailConfigured()).toBe(true);
  });
});

/** Fails in the given way, or accepts and remembers the email. */
function fakes(fail: Partial<Record<EmailProvider, FailureKind>> = {}) {
  const sent: EmailProvider[] = [];
  const tried: EmailProvider[] = [];
  const make = (p: EmailProvider) => async () => {
    tried.push(p);
    if (fail[p]) throw new EmailError(fail[p], `${p} is broken`);
    sent.push(p);
  };
  return { sent, tried, fail, transports: { resend: make("resend"), smtp: make("smtp") } };
}

it("the choice in the settings wins, and SMTP can have its own sender", () => {
  expect(emailSetup({ ...fromEnv({ ...RESEND, ...SMTP, EMAIL_PROVIDER: "resend" }), preferred: "smtp" })).toMatchObject({ primary: "smtp", fallback: "resend", ignored: null });
  expect(emailSetup({ ...fromEnv(RESEND), preferred: "smtp" })).toMatchObject({ primary: "resend", ignored: "smtp" });
  const env = { ...SMTP, EMAIL_FROM: "", SMTP_FROM: "smtp@support.test" };
  expect(emailSetup(fromEnv(env))).toMatchObject({ primary: "smtp", fallback: null });
  expect(senderOf("smtp", fromEnv({ ...env, EMAIL_FROM: "a@support.test" }))).toBe("smtp@support.test");
  expect(senderOf("resend", fromEnv({ ...env, EMAIL_FROM: "a@support.test" }))).toBe("a@support.test");
  expect(missingSettings(fromEnv({ SMTP_HOST: "x", EMAIL_FROM: "a" }))).toEqual({ resend: ["API key"], smtp: ["Port", "Username", "Password"] });
});

describe("sending alerts", () => {
  const silent: Senders = { email: async () => {}, telegram: async () => {}, push: async () => {} };
  beforeEach(async () => {
    setEnv({ ...RESEND, ...SMTP });
    // The dispatcher works on all workspaces, so start from an empty queue.
    while (await dispatchNotifications(silent));
  });

  async function alert(only?: EmailProvider) {
    const ws = await setupWorkspace();
    await sendTestAlert(ws.owner.ctx, only);
    const where = eq(notifications.workspaceId, ws.workspace.id);
    const row = async () => (await db.select().from(notifications).where(where))[0]!;
    const due = () => db.update(notifications).set({ nextAttemptAt: new Date(0) }).where(where);
    const dispatch = (f: ReturnType<typeof fakes>) => dispatchNotifications({ ...silent, email: (to, m, id, o, mail) => realSenders.email(to, m, id, { ...o, transports: f.transports }, mail) });
    return { ws, row, due, dispatch, status: () => emailSettings(ws.owner.ctx) };
  }

  it("with the primary, when it works", async () => {
    const a = await alert(), f = fakes();
    await a.dispatch(f);
    expect(f.tried).toEqual(["resend"]);
    expect(await a.row()).toMatchObject({ status: "sent", provider: "resend", failures: null, trying: null, error: null });
    expect(await a.status()).toMatchObject({ primary: "resend", fallback: "smtp", resend: { failing: false, failed: null, sentAt: expect.any(Date) }, smtp: { sentAt: null } });
  });

  it("with the fallback when the primary fails, and warns until the primary works again", async () => {
    const a = await alert();
    await a.dispatch(fakes({ resend: "provider" }));
    expect(await a.row()).toMatchObject({ status: "sent", provider: "smtp", error: null, failures: [{ provider: "resend", error: "resend is broken" }] });
    expect((await a.status()).resend).toMatchObject({ failing: true, failed: { sentWith: "smtp", error: "resend is broken" } });
    expect((await recentNotifications(a.ws.owner.ctx))[0]).toMatchObject({ provider: "smtp", failures: [{ provider: "resend" }] });
    await sendTestAlert(a.ws.owner.ctx, "resend");
    await a.dispatch(fakes());
    expect((await a.status()).resend).toMatchObject({ failing: false, failed: { error: "resend is broken" } });
  });

  it("writes down both reasons when both fail, and tries again later", async () => {
    const a = await alert(), f = fakes({ resend: "provider", smtp: "provider" });
    await a.dispatch(f);
    expect(f.tried).toEqual(["resend", "smtp"]);
    expect(await a.row()).toMatchObject({ status: "pending", provider: null, trying: null, error: "Resend: resend is broken · SMTP: smtp is broken", failures: [{ provider: "resend" }, { provider: "smtp" }] });
    f.fail = {};
    await a.due();
    const works = fakes();
    await a.dispatch(works);
    expect(works.sent).toEqual(["resend"]);
    expect(await a.row()).toMatchObject({ status: "sent", failures: null, error: null });
  });

  it("follows the choice of the workspace, and writes down every attempt", async () => {
    const a = await alert();
    await setPrimary(a.ws.owner.ctx, "smtp", { confirmed: true });
    const both = fakes({ smtp: "provider", resend: "provider" });
    await a.dispatch(both);
    expect(both.tried).toEqual(["smtp", "resend"]);
    await a.due();
    await a.dispatch(fakes({ smtp: "provider" }));
    const log = await db.select().from(deliveryLog).where(eq(deliveryLog.workspaceId, a.ws.workspace.id)).orderBy(deliveryLog.createdAt);
    expect(log).toMatchObject([
      { status: "retry", attempts: 1, provider: null, about: "alert.test", recipient: a.ws.owner.ctx.email },
      { status: "sent", attempts: 2, provider: "resend", error: "SMTP: smtp is broken" },
    ]);
  });

  it("invitations are written down too, without the link in them", async () => {
    const ws = await setupWorkspace();
    await inviteUser(ws.owner.ctx, { email: `${unique("new")}@example.com`, roleId: (await ws.role("developer")).id, clientId: null });
    const [log] = await db.select().from(deliveryLog).where(eq(deliveryLog.workspaceId, ws.workspace.id));
    expect(log).toMatchObject({ about: "invitation", status: "sent", eventId: null });
    expect(JSON.stringify(log)).not.toContain("token");
  });

  it("a bad address goes to nobody else, and is not tried again", async () => {
    const a = await alert(), f = fakes({ resend: "message" });
    await a.dispatch(f);
    expect(f.tried).toEqual(["resend"]);
    expect(await a.row()).toMatchObject({ status: "failed", failures: [{ provider: "resend" }] });
  });

  it("never sends again after the worker died during SMTP", async () => {
    setEnv({ EMAIL_PROVIDER: "smtp" });
    const a = await alert(), f = fakes();
    let during: string | null = null;
    const send = f.transports.smtp;
    f.transports.smtp = async () => {
      during = (await a.row()).trying;
      await send();
    };
    await a.dispatch(f);
    // Written down before the server got it.
    expect(during).toBe("smtp");
    // As if the worker had died before it could save the result.
    await db.update(notifications).set({ status: "pending", trying: "smtp" }).where(eq(notifications.id, (await a.row()).id));
    await a.due();
    await a.dispatch(f);
    expect(f.sent).toEqual(["smtp"]);
    expect(await a.row()).toMatchObject({ status: "failed", error: expect.stringContaining("may have arrived") });
  });

  it("asks only Resend again after the worker died during Resend, because it knows the key", async () => {
    const a = await alert();
    await db.update(notifications).set({ trying: "resend" }).where(eq(notifications.id, (await a.row()).id));
    const f = fakes({ resend: "provider" });
    await a.dispatch(f);
    await a.due();
    await a.dispatch(f);
    expect(f.tried).toEqual(["resend", "resend"]);
    expect(await a.row()).toMatchObject({ status: "pending", trying: "resend" });
  });

  it("stops when the connection broke after the email was handed over", async () => {
    setEnv({ EMAIL_PROVIDER: "smtp" });
    const a = await alert(), f = fakes({ smtp: "unclear" });
    await a.dispatch(f);
    await a.due();
    await a.dispatch(f);
    expect(f.tried).toEqual(["smtp"]);
    expect((await a.row()).status).toBe("failed");
  });

  it("two workers at once send it once", async () => {
    const a = await alert(), f = fakes();
    await Promise.all([a.dispatch(f), a.dispatch(f), a.dispatch(f)]);
    expect(f.sent).toHaveLength(1);
  });

  it("tests one provider alone: only the email, no fallback and no retry", async () => {
    const ws = await setupWorkspace();
    await updateWorkspaceSettings(ws.owner.ctx, { name: "Test", timezone: "UTC", settings: { alertEmails: [], telegramChatId: "-100123" } });
    await sendTestAlert(ws.owner.ctx, "smtp");
    const rows = await db.select().from(notifications).where(eq(notifications.workspaceId, ws.workspace.id));
    expect(rows).toMatchObject([{ channel: "email", onlyProvider: "smtp" }]);
    const a = await alert("smtp"), f = fakes({ smtp: "provider" });
    await a.dispatch(f);
    expect(f.tried).toEqual(["smtp", "smtp"]); // One for each workspace.
    expect((await a.row()).status).toBe("failed");
    setEnv({ SMTP_HOST: "" });
    await expect(sendTestAlert(ws.owner.ctx, "smtp")).rejects.toThrow("isn't fully set");
  });
});

it("knows which failures are about the message", () => {
  const resend = (statusCode: number | null, message = "x", name = "validation_error") => resendFailure({ statusCode, message, name });
  expect(resend(422, "Invalid `to` field.")).toBe("message");
  expect(resend(422, "Invalid `from` field.")).toBe("provider");
  expect([null, 401, 403, 429, 500, 503].map((s) => resend(s))).toEqual(Array(6).fill("provider"));
  expect(resend(409)).toBe("busy");
  const rcpt = (responseCode: number, message: string) => smtpFailure({ code: "EENVELOPE", command: "RCPT TO", responseCode, message }, false);
  expect(rcpt(550, "550 5.1.1 User unknown")).toBe("message");
  expect(rcpt(554, "554 5.7.1 Relay access denied")).toBe("provider");
  expect(rcpt(450, "450 4.2.0 Greylisted")).toBe("provider");
  expect(smtpFailure({ code: "EAUTH", responseCode: 535, message: "x" }, false)).toBe("provider");
});

describe("the real clients, against servers on this computer", () => {
  const mail: ReadyEmail = { from: RESEND.EMAIL_FROM, to: "to@example.com", subject: "Hi", html: "<b>Same words</b>", text: "Same words", key: "key-1" };
  let server: Server | HttpServer | undefined;
  afterEach(() => void server?.close());
  const listen = async (s: Server | HttpServer) => {
    server = s;
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    return String((s.address() as AddressInfo).port);
  };

  /** `on` changes the answer to a command, or drops the connection. */
  async function smtpServer(on: Record<string, string | "drop"> = {}) {
    const got: string[] = [];
    const port = await listen(createTcp((socket) => {
      let body: string | null = null;
      socket.on("error", () => undefined);
      const say = (key: string, normal: string) => (on[key] === "drop" ? socket.destroy() : void socket.write(`${on[key] ?? normal}\r\n`));
      say("greeting", "220 test");
      socket.on("data", (data) => {
        for (const line of data.toString().split("\r\n")) {
          if (body !== null) {
            if (line === ".") {
              got.push(body);
              body = null;
              say("end", "250 2.0.0 ok");
            } else body += `${line}\n`;
          } else if (/^EHLO/.test(line)) socket.write("250-test\r\n250 AUTH PLAIN\r\n");
          else if (/^AUTH/.test(line)) say("auth", "235 ok");
          else if (/^MAIL/.test(line)) say("mail", "250 ok");
          else if (/^RCPT/.test(line)) say("rcpt", "250 ok");
          else if (/^DATA/.test(line)) {
            body = "";
            say("data", "354 go");
          } else if (/^QUIT/.test(line)) socket.end("221 bye\r\n");
        }
      });
    }));
    setEnv({ ...SMTP, SMTP_PORT: port });
    return got;
  }
  const kind = (p: EmailProvider) => realTransports[p](mail, fromEnv()).then(() => "sent", (e: EmailError) => e.kind);

  it("SMTP sends both versions, with our own id", async () => {
    const got = await smtpServer();
    expect(await kind("smtp")).toBe("sent");
    expect(got).toHaveLength(1);
    for (const part of ["multipart/alternative", "text/plain", "text/html", "Same words", "Message-ID: <key-1@support.test>"]) expect(got[0]).toContain(part);
  });

  it.each([
    ["auth", "535 5.7.8 bad login", "provider"],
    ["rcpt", "550 5.1.1 no such user", "message"],
    ["rcpt", "drop", "provider"],
    ["greeting", "drop", "provider"],
    ["end", "451 4.3.0 try later", "provider"],
    ["end", "drop", "unclear"],
  ])("SMTP: %s answers %s → %s", async (step, answer, expected) => {
    await smtpServer({ [step]: answer });
    expect(await kind("smtp")).toBe(expected);
  });

  it("nothing listens on the SMTP port: Resend sends it, with the key and both versions", async () => {
    const requests: { key: unknown; body: Record<string, unknown> }[] = [];
    const port = await listen(createHttp((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d)).on("end", () => {
        requests.push({ key: req.headers["idempotency-key"], body: JSON.parse(body) });
        res.setHeader("content-type", "application/json").end('{"id":"1"}');
      });
    }));
    setEnv({ ...RESEND, ...SMTP, SMTP_PORT: "1", EMAIL_PROVIDER: "smtp", RESEND_BASE_URL: `http://127.0.0.1:${port}` });
    expect(await deliver(mail, { config: fromEnv() })).toMatchObject({ provider: "resend", failures: [{ provider: "smtp" }] });
    expect(requests).toMatchObject([{ key: "key-1", body: { to: "to@example.com", html: mail.html, text: mail.text } }]);
  });

  it.each([[422, "message"], [401, "provider"], [500, "provider"]])("Resend answers %i → %s", async (status, expected) => {
    const port = await listen(createHttp((_, res) => void res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ statusCode: status, name: "x", message: "no" }))));
    setEnv({ ...RESEND, RESEND_BASE_URL: `http://127.0.0.1:${port}` });
    expect(await kind("resend")).toBe(expected);
  });

  it("a password that the server repeats is never kept", async () => {
    const plain = Buffer.from(`\0user\0${PASS}`).toString("base64");
    await smtpServer({ auth: `535 5.7.8 refused ${PASS} ${plain}` });
    setEnv({ RESEND_API_KEY: "" });
    const err = await deliver(mail, { config: fromEnv() }).catch((e: Error) => e.message);
    expect(err).toContain("[hidden]");
    expect(err).not.toContain(PASS);
    expect(err).not.toContain(plain);
    expect(hideSecrets("no secrets here", fromEnv())).toBe("no secrets here");
  });
});
