import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { CleanupView, FoundFolder } from "@/modules/vault/cleanup/words";
import { LastBadge, Preview, Result, Rules, Running } from "@/modules/vault/ui/cleanup";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/modules/vault/actions", () => ({}));
const no = () => undefined;
const reload = async () => undefined;
const text = (page: string) => page.replace(/<[^>]*>/g, "").replaceAll("&#x27;", "'");
const MB = 1024 * 1024;
const folder = (path: string, role: FoundFolder["role"], messages: number, mb: number, extra: Partial<FoundFolder> = {}): FoundFolder => ({ path, name: path, role, uidValidity: "1", messages, bytes: mb * MB, oldest: "2020-01-05T10:00:00Z", newest: "2022-01-05T10:00:00Z", sample: [], ...extra });
const view = (extra: Partial<CleanupView> = {}): CleanupView => ({
  id: "c1", mailboxId: "m1", address: "info@example.com", state: "ready", mode: null, what: "Spam + older than 2 years", mine: true, who: "Amr", progress: [], total: 1240, usedMb: 4000, limitMb: 5000, usedAfterMb: null, copy: null, stopping: false, waiting: false, error: null, finishedAt: null,
  found: { folders: [folder("Junk", "junk", 240, 500), folder("Inbox", "inbox", 1000, 2000, { sample: [{ date: "2022-01-05T10:00:00Z", from: "shop@example.net", subject: "<b>Sale</b>", bytes: MB }] })], notes: [], more: false, trash: "Trash" },
  ...extra,
});

it("starts with nothing chosen, all folders but Sent, Drafts and Archive, and starred emails kept", () => {
  const page = renderToStaticMarkup(<Rules folders={[["Inbox", "inbox"], ["Junk", "junk"], ["Sent", "sent"], ["Archive", "archive"], ["Drafts", "drafts"]].map(([name, role]) => ({ path: name!, name: name!, role: role as "inbox" }))} space={{ usedMb: 900, limitMb: 1000 }} pending={false} error={null} onSubmit={no} />);
  const boxes = Object.fromEntries([...page.matchAll(/<input type="checkbox"([^>]*)\/><span[^>]*>([^<]*)/g)].map((m) => [m[2], { checked: m[1]!.includes("checked"), disabled: m[1]!.includes("disabled") }]));
  expect(boxes).toMatchObject({ Spam: { checked: false, disabled: false }, Trash: { disabled: true }, Inbox: { checked: true }, Junk: { checked: true }, Sent: { checked: false, disabled: false }, Archive: { checked: false }, Drafts: { checked: false, disabled: true }, "Keep starred emails": { checked: true } });
});

it("the preview says what happens to each folder and what it really frees", () => {
  const page = renderToStaticMarkup(<Preview view={view()} tz="Africa/Cairo" reload={reload} onAgain={no} />);
  const words = text(page);
  for (const part of ["1,240 messages", "2.4 GB", "deleted for good", "moved to Trash", "Used now 3.9 GB → after it about 3.4 GB of 4.9 GB", "still takes space", "See the newest 1", "Download a copy first", "Clean up 1,240 messages"]) expect(words).toContain(part);
  expect(page).toContain("&lt;b&gt;Sale");
  const none = text(renderToStaticMarkup(<Preview view={view({ found: { ...view().found!, trash: null, more: true } })} tz="Africa/Cairo" reload={reload} onAgain={no} />));
  for (const part of ["More than 50,000 emails fit", "has no trash folder", "Type info@example.com to confirm", "Delete 1,240 messages"]) expect(none).toContain(part);
  expect(text(renderToStaticMarkup(<Preview view={view({ total: 0, found: { folders: [], notes: ["There is no spam folder in this mailbox."], more: false, trash: null } })} tz="Africa/Cairo" reload={reload} onAgain={no} />))).toContain("Nothing to clean up");
});

it("shows how far it is, and how it ended", () => {
  const running = view({ state: "running", mode: "trash", progress: [{ path: "Junk", next: 240, messages: 240, bytes: 500 * MB }, { path: "Inbox", next: 380, messages: 380, bytes: 700 * MB }] });
  expect(text(renderToStaticMarkup(<Running view={running} reload={reload} />))).toContain("50% · 620 messages of 1,240, 1.2 GB");
  expect(text(renderToStaticMarkup(<LastBadge last={running} />))).toContain("Cleaning up… 50%");
  const done = text(renderToStaticMarkup(<Result onAgain={no} onClose={no} view={{ ...running, state: "done", usedAfterMb: 3500, progress: [running.progress[0]!, { ...running.progress[1]!, error: "The server refused to delete here." }] }} />));
  for (const part of ["Done, but not everywhere", "Space freed: 500 MB", "Used before 3.9 GB, now 3.4 GB", "The server refused to delete here.", "Empty the trash"]) expect(done).toContain(part);
  expect(text(renderToStaticMarkup(<Result onAgain={no} onClose={no} view={view({ state: "failed", error: "No answer in time" })} />))).toContain("The preview didn't work");
});
