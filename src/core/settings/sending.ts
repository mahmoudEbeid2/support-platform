import { randomUUID } from "node:crypto";
import { and, count, desc, eq, gt, isNotNull, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { diff, logUserAction } from "@/core/activity/service";
import { db, type Tx } from "@/core/db/client";
import { ConfirmError, UserError } from "@/core/errors";
import { deliveryLog } from "@/core/events/schema";
import { coreSettingsSchema, telegramChat } from "@/core/manifest";
import { EMAIL_PROVIDERS, type EmailProvider, emailSetup, fromEnv, type MailConfig, missingSettings, type ResendConfig, SECURITY, type SmtpConfig } from "@/core/notifications/email/config";
import { explain } from "@/core/notifications/email/explain";
import { authorize, type CurrentUser } from "@/core/permissions/can";
import { decrypt, encrypt, vaultProblem } from "@/core/secrets/crypto";
import { type SecretName, workspaceSecrets } from "@/core/secrets/schema";
import { workspaces, workspaceSettings } from "@/core/workspaces/schema";

/**
 * How emails and Telegram messages leave: the values of the settings pages first,
 * and for each empty one the value of the server env.
 */

/* ---------- Reading ---------- */

type SmtpFields = Omit<SmtpConfig, "password">;
type ResendFields = Omit<ResendConfig, "apiKey">;
const text = z.string().catch("");
const sender = { fromName: text, fromAddress: text, replyTo: text };
const NAMESPACE = "email";
/** An inbox of our own, that test emails are sent to. */
export interface SeedFields { address: string; username: string; host: string; port: number; inbox: string; spam: string }
export interface SeedInbox extends SeedFields { password: string }
const NO_SEED: SeedFields = { address: "", username: "", host: "", port: 993, inbox: "INBOX", spam: "[Gmail]/Spam" };
/** What is in the database. Forgiving: a row that can't be read must not stop every email. */
const storedFields = z.object({
  smtp: z.object({ host: text, port: text, security: z.enum(["", ...SECURITY]).catch(""), username: text, ...sender }).catch({ host: "", port: "", security: "", username: "", fromName: "", fromAddress: "", replyTo: "" }),
  resend: z.object(sender).catch({ fromName: "", fromAddress: "", replyTo: "" }),
  seed: z.object({ address: text, username: text, host: text, port: z.number().int().catch(993), inbox: z.string().catch("INBOX"), spam: z.string().catch("[Gmail]/Spam") }).catch(NO_SEED),
});

interface Stored {
  fields: { smtp: SmtpFields; resend: ResendFields; seed: SeedFields };
  provider: EmailProvider | "";
  telegramChatId: string;
  /** Still closed. They are only opened when something is sent. */
  secrets: Partial<Record<SecretName, { id: string; valueEnc: string; updatedAt: Date }>>;
}

async function read(ex: typeof db | Tx, workspaceId: string): Promise<Stored> {
  const rows = await ex.select({ namespace: workspaceSettings.namespace, data: workspaceSettings.data }).from(workspaceSettings).where(eq(workspaceSettings.workspaceId, workspaceId));
  const secrets = await ex.select().from(workspaceSecrets).where(eq(workspaceSecrets.workspaceId, workspaceId));
  const of = (namespace: string) => rows.find((r) => r.namespace === namespace)?.data ?? {};
  const core = coreSettingsSchema.parse(of("core"));
  return {
    fields: storedFields.parse(of(NAMESPACE)), provider: core.emailProvider, telegramChatId: core.telegramChatId,
    secrets: Object.fromEntries(secrets.map((s) => [s.name, { id: s.id, valueEnc: s.valueEnc, updatedAt: s.updatedAt }])),
  };
}

/** The other process sees a change after this long. The one that saved it sees it at once. */
export const CACHE_MS = 10_000;
// Pages and actions can have their own copy of this file, but there is one process.
const g = globalThis as unknown as { __sending?: Map<string, { until: number; value: Promise<Stored> }> };
const cache = (g.__sending ??= new Map());

function cached(workspaceId: string) {
  const hit = cache.get(workspaceId);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = read(db, workspaceId);
  const entry = { until: Date.now() + CACHE_MS, value };
  cache.set(workspaceId, entry);
  // An error isn't kept.
  value.catch(() => cache.get(workspaceId) === entry && cache.delete(workspaceId));
  return value;
}

const placeOf = (id: string) => ({ table: "workspace_secrets", column: "value_enc", id });

/**
 * The value of a secret. When it can't be opened it counts as empty, and never falls
 * back to the env: that one could belong to another server.
 */
function open(stored: Stored, name: SecretName, env: string): { value: string; broken: boolean } {
  const row = stored.secrets[name];
  if (!row) return { value: env, broken: false };
  try {
    return { value: decrypt(row.valueEnc, placeOf(row.id)), broken: false };
  } catch {
    return { value: "", broken: true };
  }
}

/** The dashboard value of every field, or else the one of the env. */
const over = <T extends object>(env: T, own: Partial<T>) => ({ ...env, ...Object.fromEntries(Object.entries(own).filter(([, v]) => v)) }) as T;

function merge(stored: Stored): MailConfig {
  const env = fromEnv();
  return {
    smtp: { ...over(env.smtp, stored.fields.smtp), password: open(stored, "smtp_password", env.smtp.password).value },
    resend: { ...over(env.resend, stored.fields.resend), apiKey: open(stored, "resend_api_key", env.resend.apiKey).value },
    preferred: stored.provider || env.preferred,
  };
}

/** How the emails of a workspace go out now. */
export const mailConfig = async (workspaceId: string | null): Promise<MailConfig> => (workspaceId ? merge(await cached(workspaceId)) : fromEnv());

const allWorkspaces = async () => (await db.select({ id: workspaces.id }).from(workspaces)).map((w) => w.id);

/** Whether we can send emails. Without a workspace, on the sign-in pages: whether any workspace can. */
export async function emailConfigured(workspaceId?: string) {
  if (workspaceId) return emailSetup(await mailConfig(workspaceId)).primary !== null;
  if (emailSetup(fromEnv()).primary) return true;
  for (const id of await allWorkspaces()) if (emailSetup(await mailConfig(id)).primary) return true;
  return false;
}

/** Empty: Telegram isn't set up. */
export const telegramToken = async (workspaceId: string) => open(await cached(workspaceId), "telegram_bot_token", process.env.TELEGRAM_BOT_TOKEN ?? "").value;

/** For Globalping, which looks at sites from other countries. Empty: we use it without an account. */
export const globalpingToken = async (workspaceId: string) => open(await cached(workspaceId), "globalping_token", "").value;

/** Null: there is none, or its password can't be opened. */
export async function seedInbox(workspaceId: string): Promise<SeedInbox | null> {
  const stored = await cached(workspaceId);
  const { value: password } = open(stored, "seed_inbox_password", "");
  return password && stored.fields.seed.host && stored.fields.seed.address ? { ...stored.fields.seed, password } : null;
}

/** For asking Spamhaus with an account. Empty: we ask without one. */
export const spamhausKey = async (workspaceId: string) => open(await cached(workspaceId), "spamhaus_dqs_key", "").value;

/** Every bot that people can connect to. */
export async function telegramTokens() {
  const tokens = await Promise.all((await allWorkspaces()).map(telegramToken));
  return [...new Set(tokens.filter(Boolean))];
}

/* ---------- The pages ---------- */

export type Source = "dashboard" | "env" | null;
export interface FieldView { value: string; env: string; source: Source }
/** Everything the page may know about a secret. Never the value. */
export interface SecretView { source: Source; changedAt: Date | null; broken: boolean }

const secretView = (stored: Stored, name: SecretName, env: string): SecretView => {
  const row = stored.secrets[name];
  return { source: row ? "dashboard" : env ? "env" : null, changedAt: row?.updatedAt ?? null, broken: open(stored, name, env).broken };
};
const fieldViews = <T extends object>(own: T, env: object) =>
  Object.fromEntries(Object.entries(own).map(([k, v]) => {
    const fallback = (env as Record<string, string>)[k] ?? "";
    return [k, { value: v, env: fallback, source: v ? "dashboard" : fallback ? "env" : null }];
  })) as Record<keyof T, FieldView>;

/** The last time it worked, and the last time it didn't. */
async function lastTries(workspaceId: string, by: EmailProvider | "telegram") {
  const latest = async (where: SQL | undefined) =>
    (await db.select({ at: deliveryLog.createdAt, error: deliveryLog.error, provider: deliveryLog.provider, status: deliveryLog.status, failures: deliveryLog.failures })
      .from(deliveryLog).where(and(eq(deliveryLog.workspaceId, workspaceId), where)).orderBy(desc(deliveryLog.createdAt)).limit(1))[0] ?? null;
  const [sent, failed] = await Promise.all([
    latest(and(eq(deliveryLog.provider, by), eq(deliveryLog.status, "sent"))),
    latest(by === "telegram" ? and(eq(deliveryLog.channel, "telegram"), isNotNull(deliveryLog.error)) : sql`${deliveryLog.failures} @> ${JSON.stringify([{ provider: by }])}::jsonb`),
  ]);
  const error = failed && (by === "telegram" ? failed.error! : failed.failures!.find((f) => f.provider === by)!.error);
  return {
    sentAt: sent?.at ?? null,
    failed: failed && { at: failed.at, error: error!, sentWith: failed.status === "sent" ? (failed.provider as EmailProvider | null) : null },
    /** It didn't work the last time. */
    failing: Boolean(failed && (!sent || failed.at > sent.at)),
  };
}

const triedWith = (p: EmailProvider, c: MailConfig) => ({ from: c[p].fromAddress, ...(p === "smtp" && { host: c.smtp.host, port: c.smtp.port }) });

export async function emailSettings(user: CurrentUser) {
  authorize(user, "settings.email");
  const stored = await read(db, user.workspace.id);
  const config = merge(stored);
  const env = fromEnv();
  const missing = missingSettings(config);
  const setup = emailSetup(config);
  const [smtp, resend] = await Promise.all((["smtp", "resend"] as const).map(async (p) => {
    const last = await lastTries(user.workspace.id, p);
    return { missing: missing[p], ...last, failed: last.failed && { ...last.failed, plain: explain(p, last.failed.error, triedWith(p, config)) } };
  }));
  return {
    ...setup, chosen: stored.provider, locked: vaultProblem(),
    smtp: { ...smtp!, fields: fieldViews(stored.fields.smtp, env.smtp), secret: secretView(stored, "smtp_password", env.smtp.password) },
    resend: { ...resend!, fields: fieldViews(stored.fields.resend, env.resend), secret: secretView(stored, "resend_api_key", env.resend.apiKey) },
  };
}

export async function telegramSettings(user: CurrentUser) {
  authorize(user, "settings.email");
  const stored = await read(db, user.workspace.id);
  const env = process.env.TELEGRAM_BOT_TOKEN ?? "";
  const last = await lastTries(user.workspace.id, "telegram");
  return {
    locked: vaultProblem(), chatId: stored.telegramChatId, secret: secretView(stored, "telegram_bot_token", env), ready: Boolean(open(stored, "telegram_bot_token", env).value),
    ...last, failed: last.failed && { ...last.failed, plain: explain("telegram", last.failed.error) },
  };
}

/* ---------- Saving ---------- */

/** The person typed their own password lately, see `isConfirmed`. */
export interface Confirmed { confirmed: boolean }

const optionalEmail = z.union([z.literal(""), z.string().trim().pipe(z.email("Use an email address"))]);
const senderInput = {
  fromName: z.string().trim().max(100).regex(/^[^<>"\\\p{Cc}]*$/u, "Leave out < > and quotes"),
  fromAddress: optionalEmail, replyTo: optionalEmail,
};
export const smtpInput = z.object({
  host: z.string().trim().toLowerCase().max(253).regex(/^([a-z0-9]([a-z0-9.-]*[a-z0-9])?|\[?[a-f0-9:.]+\]?)?$/, "Use a name such as mail.example.com, without https://"),
  port: z.string().trim().refine((p) => p === "" || (/^\d{1,5}$/.test(p) && Number(p) >= 1 && Number(p) <= 65_535), "Use a number from 1 to 65535"),
  security: z.enum(["", ...SECURITY]),
  username: z.string().trim().max(200),
  ...senderInput,
});
export const resendInput = z.object(senderInput);
/** Empty: it stays as it is. */
const newSecret = z.string().trim().max(500).regex(/^\P{Cc}*$/u, "Use one line").default("");

/** The ones of these pages. The key for push has its own rules, see `core/push/keys`. */
export type SendingSecret = Exclude<SecretName, "vapid_private_key">;
const SECRET_WORD: Record<SendingSecret, string> = { smtp_password: "smtpPassword", resend_api_key: "resendApiKey", telegram_bot_token: "telegramBotToken", globalping_token: "globalpingToken", seed_inbox_password: "spamTestPassword", spamhaus_dqs_key: "spamhausKey" };

async function putSecret(tx: Tx, user: CurrentUser, stored: Stored, name: SendingSecret, value: string) {
  const id = stored.secrets[name]?.id ?? randomUUID();
  const valueEnc = encrypt(value, placeOf(id));
  await tx.insert(workspaceSecrets).values({ id, workspaceId: user.workspace.id, name, valueEnc, changedBy: user.id })
    .onConflictDoUpdate({ target: workspaceSecrets.id, set: { valueEnc, changedBy: user.id, updatedAt: new Date() } });
  stored.secrets[name] = { id, valueEnc, updatedAt: new Date() };
}

async function putSettings(tx: Tx, workspaceId: string, namespace: string, data: Record<string, unknown>) {
  await tx.insert(workspaceSettings).values({ workspaceId, namespace, data })
    .onConflictDoUpdate({ target: [workspaceSettings.workspaceId, workspaceSettings.namespace], set: { data: sql`${workspaceSettings.data} || excluded.data`, updatedAt: new Date() } });
}

/** One change at a time for each workspace, and nobody works with the old values after it. */
async function change(user: CurrentUser, { confirmed }: Confirmed, fn: (tx: Tx, stored: Stored) => Promise<Record<string, unknown>>) {
  authorize(user, "settings.email");
  if (!confirmed) throw new ConfirmError();
  const workspaceId = user.workspace.id;
  await db.transaction(async (tx) => {
    await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, workspaceId)).for("update");
    const data = await fn(tx, await read(tx, workspaceId));
    if (Object.keys(data).length) await logUserAction(tx, user, { action: "settings.email", target: { type: "settings", id: workspaceId, name: "Email and Telegram" }, data });
  });
  cache.delete(workspaceId);
}

/**
 * A saved password goes only to the server it was typed for. Otherwise someone who
 * may change the host could have it sent to a server of their own, and read it there.
 */
function keepWithHost(before: MailConfig, stored: Stored, typed: boolean) {
  const after = merge(stored);
  const env = fromEnv().smtp;
  const own = Boolean(stored.secrets.smtp_password);
  if (!own && env.password && env.host && after.smtp.host !== env.host) {
    throw new UserError(`The password in the server env is for ${env.host}. Type the password for ${after.smtp.host}.`);
  }
  if (own && !typed && before.smtp.host && after.smtp.host !== before.smtp.host) {
    throw new UserError(`The saved password is for ${before.smtp.host}. Type the password for ${after.smtp.host || "the new server"}.`);
  }
}

/** Labels say which provider: "smtpHost". */
const prefixed = (p: EmailProvider, data: Record<string, unknown>) => Object.fromEntries(Object.entries(data).map(([k, v]) => [`${p}${k[0]!.toUpperCase()}${k.slice(1)}`, v]));

export async function saveProvider(user: CurrentUser, provider: EmailProvider, input: Record<string, unknown>, by: Confirmed) {
  const secret = newSecret.parse(input.secret ?? "");
  const values = provider === "smtp" ? smtpInput.parse(input) : resendInput.parse(input);
  const name = provider === "smtp" ? "smtp_password" : "resend_api_key";
  await change(user, by, async (tx, stored) => {
    const before = merge(stored);
    const changes = prefixed(provider, diff(stored.fields[provider] as unknown as Record<string, unknown>, values));
    Object.assign(stored.fields, { [provider]: values });
    if (secret) await putSecret(tx, user, stored, name, secret);
    if (provider === "smtp") keepWithHost(before, stored, Boolean(secret));
    await putSettings(tx, user.workspace.id, NAMESPACE, { [provider]: values });
    return { ...changes, ...(secret && { [SECRET_WORD[name]]: "changed" }) };
  });
}

export async function removeSecret(user: CurrentUser, name: SendingSecret, by: Confirmed) {
  if (!Object.hasOwn(SECRET_WORD, name)) throw new UserError("Unknown setting.");
  await change(user, by, async (tx, stored) => {
    const row = stored.secrets[name];
    if (!row) return {};
    const before = merge(stored);
    await tx.delete(workspaceSecrets).where(eq(workspaceSecrets.id, row.id));
    delete stored.secrets[name];
    if (name === "smtp_password") keepWithHost(before, stored, false);
    return { [SECRET_WORD[name]]: "removed" };
  });
}

/** Which email provider goes first. */
export async function setPrimary(user: CurrentUser, provider: EmailProvider, by: Confirmed) {
  if (!EMAIL_PROVIDERS.includes(provider)) throw new UserError("Unknown provider.");
  await change(user, by, async (tx, stored) => {
    await putSettings(tx, user.workspace.id, "core", { emailProvider: provider });
    return diff({ emailProvider: stored.provider }, { emailProvider: provider });
  });
}

export async function saveTelegram(user: CurrentUser, input: { secret?: unknown; chatId: unknown }, by: Confirmed) {
  const secret = newSecret.pipe(z.string().regex(/^(\d+:[\w-]{20,})?$/, "This doesn't look like a bot token. It is a number, a colon and a long code.")).parse(input.secret ?? "");
  const telegramChatId = telegramChat.parse(input.chatId);
  await change(user, by, async (tx, stored) => {
    if (secret) await putSecret(tx, user, stored, "telegram_bot_token", secret);
    await putSettings(tx, user.workspace.id, "core", { telegramChatId });
    return { ...diff({ telegramChatId: stored.telegramChatId }, { telegramChatId }), ...(secret && { telegramBotToken: "changed" }) };
  });
}

export async function saveGlobalpingToken(user: CurrentUser, value: unknown, by: Confirmed) {
  const secret = newSecret.pipe(z.string().regex(/^[\w.~+/=-]*$/, "This doesn't look like a token.")).parse(value ?? "");
  if (!secret) return;
  await change(user, by, async (tx, stored) => {
    await putSecret(tx, user, stored, "globalping_token", secret);
    return { globalpingToken: "changed" };
  });
}

/** For the settings page: whether there is one, never which. */
export async function globalpingTokenView(user: CurrentUser): Promise<{ view: SecretView; locked: string | null }> {
  authorize(user, "settings.email");
  return { view: secretView(await read(db, user.workspace.id), "globalping_token", ""), locked: vaultProblem() };
}

/** Labels say what they are of: "Spam test host". */
const ofSeed = (data: Record<string, unknown>) => Object.fromEntries(Object.entries(data).map(([k, v]) => [`spamTest${k[0]!.toUpperCase()}${k.slice(1)}`, v]));
const folder = z.string().trim().min(1, "Write the name of the folder").max(200).regex(/^\P{Cc}*$/u, "Use one line");
export const seedInput = z.object({
  address: optionalEmail, username: z.string().trim().max(320).default(""), host: smtpInput.shape.host,
  port: z.coerce.number().int().min(1).max(65_535), inbox: folder, spam: folder,
});

export async function saveSeedInbox(user: CurrentUser, input: Record<string, unknown>, by: Confirmed) {
  // Google shows an App Password in groups of four.
  const secret = newSecret.parse(input.secret ?? "").replace(/^(\w{4}) (\w{4}) (\w{4}) (\w{4})$/, "$1$2$3$4");
  const seed = seedInput.parse(input);
  await change(user, by, async (tx, stored) => {
    const before = stored.fields.seed;
    // Like `keepWithHost`: the saved password is only for the server it was typed for.
    if (stored.secrets.seed_inbox_password && !secret && before.host && seed.host !== before.host) throw new UserError(`The saved password is for ${before.host}. Type the password for ${seed.host || "the new server"}.`);
    if (secret) await putSecret(tx, user, stored, "seed_inbox_password", secret);
    await putSettings(tx, user.workspace.id, NAMESPACE, { seed });
    return { ...ofSeed(diff(before as unknown as Record<string, unknown>, seed)), ...(secret && { spamTestPassword: "changed" }) };
  });
}

export async function saveSpamhausKey(user: CurrentUser, value: unknown, by: Confirmed) {
  const secret = newSecret.pipe(z.string().regex(/^([a-z0-9]{20,40})?$/i, "This doesn't look like a DQS key: it has only letters and numbers.")).parse(value ?? "");
  if (!secret) return;
  await change(user, by, async (tx, stored) => {
    await putSecret(tx, user, stored, "spamhaus_dqs_key", secret);
    return { spamhausKey: "changed" };
  });
}

export async function spamSettings(user: CurrentUser) {
  authorize(user, "settings.email");
  const stored = await read(db, user.workspace.id);
  const password = secretView(stored, "seed_inbox_password", "");
  return { locked: vaultProblem(), seed: stored.fields.seed, password, ready: Boolean(password.source && !password.broken && stored.fields.seed.host && stored.fields.seed.address), key: secretView(stored, "spamhaus_dqs_key", "") };
}

/** Tests go to any address someone types, so there is a limit. */
export async function checkTestLimit(user: CurrentUser) {
  const [row] = await db.select({ n: count() }).from(deliveryLog).where(and(eq(deliveryLog.workspaceId, user.workspace.id), eq(deliveryLog.about, "test"), gt(deliveryLog.createdAt, new Date(Date.now() - 3_600_000))));
  if (row!.n >= 20) throw new UserError("That's 20 tests in one hour. Wait a little.");
}

export { triedWith };
