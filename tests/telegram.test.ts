import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { db } from "@/core/db/client";
import { notifications } from "@/core/events/schema";
import { type TelegramApi, telegramApi } from "@/core/telegram/api";
import { createTelegramLink, disconnectTelegram, pollTelegram, telegramStatus, testTelegram } from "@/core/telegram/service";
import { authTokens } from "@/core/users/schema";
import { setupWorkspace } from "./helpers";

beforeEach(async () => {
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "fake-token");
  await db.delete(authTokens).where(eq(authTokens.kind, "telegram"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function bot(messages: { text: string; type?: string; id?: number }[] = []) {
  const calls: [string, Record<string, unknown> | undefined][] = [];
  const api = (async (method: string, body?: Record<string, unknown>) => {
    calls.push([method, body]);
    if (method === "getMe") return { username: "example_bot" };
    if (method === "getUpdates") return body?.offset ? [] : messages.map((m, i) => ({ update_id: 10 + i, message: { text: m.text, chat: { id: m.id ?? 77, type: m.type ?? "private" } } }));
  }) as TelegramApi;
  return { api: () => api, calls, messages };
}

it("connects with a link that works once, and only in a private chat", async () => {
  const { owner, workspace } = await setupWorkspace();
  const b = bot();
  const link = await createTelegramLink(owner.ctx, b.api);
  expect(link).toMatch(/^https:\/\/t\.me\/example_bot\?start=[\w-]{43}$/);
  const text = `/start ${link.split("=")[1]}`;
  b.messages.push({ text, type: "group", id: -5 }, { text: "hello" }, { text: "/start wrong-code-wrong-code-wrong" });
  expect(await pollTelegram(b.api)).toBe(0);
  expect(await telegramStatus(owner.ctx)).toMatchObject({ connected: false });
  b.messages.push({ text });
  expect(await pollTelegram(b.api)).toBe(1);
  expect(b.calls).toContainEqual(["sendMessage", expect.objectContaining({ chat_id: "77" })]);
  // Read, so they don't come again.
  expect(b.calls.at(-1)).toEqual(["getUpdates", expect.objectContaining({ offset: 14 })]);
  expect(await telegramStatus(owner.ctx)).toEqual({ configured: true, connected: true });
  await testTelegram(owner.ctx);
  expect(await db.select().from(notifications).where(eq(notifications.workspaceId, workspace.id))).toMatchObject([{ channel: "telegram", recipient: "77" }]);
  await disconnectTelegram(owner.ctx);
  await expect(testTelegram(owner.ctx)).rejects.toThrow("Connect Telegram first");
  // Nobody is connecting now, so the bot isn't asked.
  const quiet = bot([{ text, id: 88 }]);
  expect(await pollTelegram(quiet.api)).toBe(0);
  expect(quiet.calls).toEqual([]);
});

it("a new link ends the one before", async () => {
  const { owner } = await setupWorkspace();
  const b = bot();
  const first = await createTelegramLink(owner.ctx, b.api);
  await createTelegramLink(owner.ctx, b.api);
  expect(await pollTelegram(bot([{ text: `/start ${first.split("=")[1]}` }]).api)).toBe(0);
});

it("never says the token when Telegram can't be reached", async () => {
  vi.stubGlobal("fetch", async (url: string) => { throw new TypeError(`failed ${url}`); });
  await expect(telegramApi("fake-token")("getMe")).rejects.toThrow(/^Telegram: TypeError$/);
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
  const { owner } = await setupWorkspace();
  await expect(createTelegramLink(owner.ctx)).rejects.toThrow("isn't set up");
});
