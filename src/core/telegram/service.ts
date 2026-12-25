import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { logActivity, logUserAction } from "@/core/activity/service";
import { consumeAuthToken, createAuthToken } from "@/core/auth/tokens";
import { db } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { emitEvent } from "@/core/events/service";
import type { CurrentUser } from "@/core/permissions/can";
import { telegramToken, telegramTokens } from "@/core/settings/sending";
import { authTokens, users, workspaceMembers } from "@/core/users/schema";
import { type TelegramApi, telegramApi } from "./api";


export async function telegramStatus(user: CurrentUser) {
  const [row] = await db.select({ chatId: users.telegramChatId }).from(users).where(eq(users.id, user.id));
  return { configured: Boolean(await telegramToken(user.workspace.id)), connected: Boolean(row?.chatId) };
}

/** A link that opens the bot. It works once, for 15 minutes. */
export async function createTelegramLink(user: CurrentUser, connectTo = telegramApi) {
  const token = await telegramToken(user.workspace.id);
  if (!token) throw new UserError("Telegram isn't set up yet. Ask an admin to add the bot under Settings › Telegram.");
  const bot = await connectTo(token)<{ username: string }>("getMe").catch(() => null);
  if (!bot) throw new UserError("Telegram doesn't answer now. Try again in a minute.");
  // A new link replaces the one before.
  await db.update(authTokens).set({ usedAt: new Date() }).where(and(eq(authTokens.userId, user.id), eq(authTokens.kind, "telegram"), isNull(authTokens.usedAt)));
  return `https://t.me/${bot.username}?start=${await createAuthToken(db, user.id, "telegram")}`;
}

export async function disconnectTelegram(user: CurrentUser) {
  await db.transaction(async (tx) => {
    await tx.update(users).set({ telegramChatId: null }).where(eq(users.id, user.id));
    await logUserAction(tx, user, { action: "account.telegram_disconnect" });
  });
}

export async function testTelegram(user: CurrentUser) {
  const [row] = await db.select({ chatId: users.telegramChatId }).from(users).where(eq(users.id, user.id));
  if (!row?.chatId) throw new UserError("Connect Telegram first.");
  await emitEvent(db, { workspaceId: user.workspace.id, module: "core", type: "alert.test", dedupeKey: `alert.test:${crypto.randomUUID()}`, payload: { by: user.email }, to: [{ channel: "telegram", recipient: row.chatId }] });
}

interface Update {
  update_id: number;
  message?: { text?: string; chat: { id: number; type: string } };
}

/** Reads what people sent to the bot, but only while someone is connecting. Returns how many were connected. */
export async function pollTelegram(connectTo = telegramApi) {
  const [waiting] = await db.select({ id: authTokens.id }).from(authTokens).where(and(eq(authTokens.kind, "telegram"), isNull(authTokens.usedAt), gt(authTokens.expiresAt, new Date()))).limit(1);
  if (!waiting) return 0;
  let connected = 0;
  // One wrong token must not stop the other bots.
  for (const token of await telegramTokens()) {
    connected += await readMessages(connectTo(token)).catch((err: Error) => {
      console.error("[telegram]", err.message);
      return 0;
    });
  }
  return connected;
}

async function readMessages(api: TelegramApi) {
  let connected = 0;
  let last = 0;
  for (const u of await api<Update[]>("getUpdates", { timeout: 0, allowed_updates: ["message"] })) {
    last = Math.max(last, u.update_id);
    const code = u.message?.text?.match(/^\/start ([\w-]{20,64})$/)?.[1];
    // In a group everyone would read the person's own news.
    if (!code || u.message!.chat.type !== "private") continue;
    const chatId = String(u.message!.chat.id);
    if (await connect(code, chatId)) {
      connected++;
      await api("sendMessage", { chat_id: chatId, text: "Connected. Your own notifications can come here now." }).catch(() => undefined);
    }
  }
  // Tells Telegram that these were read, so they don't come again.
  if (last) await api("getUpdates", { offset: last + 1, limit: 1, timeout: 0 });
  return connected;
}

const connect = (code: string, chatId: string) =>
  db.transaction(async (tx) => {
    const userId = await consumeAuthToken(tx, code, "telegram");
    if (!userId) return false;
    const [account] = await tx.update(users).set({ telegramChatId: chatId }).where(and(eq(users.id, userId), isNull(users.disabledAt))).returning();
    if (!account) return false;
    const [member] = await tx.select({ workspaceId: workspaceMembers.workspaceId }).from(workspaceMembers).where(and(eq(workspaceMembers.userId, userId), sql`${workspaceMembers.status} = 'active'`)).orderBy(workspaceMembers.createdAt).limit(1);
    await logActivity(tx, { workspaceId: member?.workspaceId ?? null, actor: { id: userId, label: account.email }, action: "account.telegram_connect" });
    return true;
  });
