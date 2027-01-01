import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { SUGGESTED, type RunRow, type RunView } from "@/modules/vault/cleanup/many";
import { BoxPolicies } from "@/modules/vault/ui/box-policies";
import { RunPreview, RunResult, RunRunning } from "@/modules/vault/ui/many-cleanup";
import { PolicyForm } from "@/modules/vault/ui/policies";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/modules/vault/actions", () => ({}));
const no = () => undefined;
const reload = async () => undefined;
const html = renderToStaticMarkup;
const text = (page: string) => page.replace(/<[^>]*>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ");
const MB = 1024 * 1024;
const row = (address: string, siteId: string, extra: Partial<RunRow> = {}): RunRow => ({
  id: address, mailboxId: address, address, siteId, site: `Site ${siteId}`, state: "ready", begun: false, folders: [{ name: "Junk", role: "junk", messages: 200, bytes: 100 * MB, oldest: "2020-01-05T10:00:00Z" }, { name: "Inbox", role: "inbox", messages: 1000, bytes: 900 * MB, oldest: "2019-01-05T10:00:00Z" }],
  messages: 1200, bytes: 1000 * MB, oldest: "2019-01-05T10:00:00Z", done: { next: 0, messages: 0, bytes: 0, freed: 0 }, usedMb: 3000, limitMb: 5000, usedAfterMb: null, hasTrash: true, more: false, notes: [], waiting: false, error: null, ...extra,
});
const view = (extra: Partial<RunView> = {}): RunView => ({
  id: "r", state: "ready", mode: null, dry: false, what: "Spam + Inbox older than 2 years", who: "Amr", mine: true, rows: [row("a@x.example", "1"), row("b@x.example", "1"), row("c@y.example", "2", { hasTrash: false })],
  skipped: [{ mailboxId: "p", address: "pop@x.example", siteId: "1", site: "Site 1", why: "Cleaning up needs IMAP." }], summary: null, copy: null, stopping: false, error: null, at: "2026-01-01T10:00:00Z", finishedAt: null, ...extra,
});

it("the preview has the totals on top, a line for each mailbox, and what is skipped", () => {
  const page = html(<RunPreview view={view()} tz="UTC" reload={reload} onAgain={no} />);
  // The one without a trash folder can't be moved, so it doesn't count.
  for (const part of ["2 mailboxes on 1 site · 2,400 messages · 2 GB", "a@x.example", "05 Jan 2019", "2.9 GB → 2.8 GB", "has no trash folder", "Skipped: 1 mailbox", "pop@x.example", "needs IMAP", "Frees about 200 MB", "Download copies first", "Clean up 2,400 messages"]) expect(text(page)).toContain(part);
  expect([...page.matchAll(/type="checkbox"([^>]*)/g)].map((m) => [m[1]!.includes("checked"), m[1]!.includes("disabled")])).toEqual([[true, false], [true, false], [false, true]]);
  expect(text(html(<RunPreview view={view({ rows: [row("a@x.example", "1", { folders: [], messages: 0, bytes: 0 })] })} tz="UTC" reload={reload} onAgain={no} />))).toContain("Nothing to clean up");
});

it("shows each mailbox while it works, and how all of it ended", () => {
  const rows = [row("a@x.example", "1", { state: "done", begun: true, done: { next: 1200, messages: 1200, bytes: 1000 * MB, freed: 100 * MB }, usedAfterMb: 2900 }), row("b@x.example", "1", { state: "running", begun: true })];
  const going = text(html(<RunRunning view={view({ state: "running", mode: "trash", rows })} />));
  for (const part of ["50% · 1,200 messages of 2,400", "Waits for its turn", "Stop"]) expect(going).toContain(part);
  const over = text(html(<RunResult onAgain={no} onClose={no} view={view({ state: "done", mode: "trash", rows: [rows[0]!, row("b@x.example", "1", { state: "failed", begun: true, error: "No answer in time" })], summary: { mailboxes: 1, sites: 1, messages: 1200, bytes: 1000 * MB, freed: 100 * MB, failed: 1, skipped: 1, more: 0 } })} />));
  for (const part of ["Done, but not everywhere", "1,200 messages, 100 MB freed on 1 mailbox", "900 MB", "No answer in time"]) expect(over).toContain(part);
});

it("a policy warns when it reaches real emails, and can't be set to delete them", () => {
  const form = (roles: ("junk" | "inbox")[]) => text(html(<PolicyForm sites={[]} boxes={[]} onDone={no} policy={{ ...SUGGESTED[0]!, id: "p", rules: { ...SUGGESTED[0]!.rules, roles } }} />));
  expect(form(["junk"])).not.toContain("reaches real emails");
  expect(form(["junk", "inbox"])).toContain("They are moved to Trash, never deleted for good");
  expect(form(["inbox"])).not.toContain("Delete permanently");
});

it("a mailbox names its policies and their last run", () => {
  const page = text(html(<BoxPolicies tz="UTC" policies={[{ id: "1", name: "Old spam", when: "Every Sunday at 03:30", onlyLooks: true, last: { at: "2026-01-01T10:00:00Z", dry: true, messages: 12, bytes: 3 * MB, freed: 0, problem: null } }, { id: "2", name: "New", when: "Every day at 04:00", onlyLooks: false, last: null }]} />));
  for (const part of ["Old spam · Every Sunday at 03:30 · only looks", "12 messages, 3 MB would go", "Didn't run yet"]) expect(page).toContain(part);
});
