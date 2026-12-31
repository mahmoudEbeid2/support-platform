import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { readText } from "@/modules/vault/import/read";
import { toRows } from "@/modules/vault/import/rows";
import type { Plan } from "@/modules/vault/import/service";
import { Columns, Done, Review } from "@/modules/vault/ui/bulk-import";

vi.mock("@/modules/vault/actions", () => ({ planImportAction: vi.fn(), testImportAction: vi.fn(), bulkImportAction: vi.fn() }));
const no = () => undefined;
const plan: Plan = {
  sites: [{ id: "s1", name: "Example", domain: "example.com" }], canCreate: true,
  domains: { "example.com": { siteId: "s1", create: "example.com" }, "vordal.bg": { siteId: null, create: "vordal.bg" } },
  existing: { "old@example.com": { id: "m1", siteId: "s1", settings: { address: "old@example.com", username: "old@example.com", incomingType: "imap", incomingHost: "own.example.com", incomingPort: 993, incomingSecurity: "ssl", outgoingHost: "own.example.com", outgoingPort: 465, outgoingSecurity: "ssl" } } },
};

it("the review hides the passwords, and says what happens to each line", () => {
  const read = readText("new@example.com fake-1\nold@example.com fake-2\nx@vordal.bg fake-3\nempty@example.com");
  if (!read || !("mailboxes" in read)) throw new Error("Nothing read");
  const page = renderToStaticMarkup(<Review start={toRows(read.mailboxes, plan)} plan={plan} companies={{}} onBusy={no} onBack={no} onDone={no} />);
  expect(page).not.toContain("fake-");
  const words = page.replace(/<[^>]*>/g, "");
  for (const part of ["Import 1 mailbox", "No site for", "Create site vordal.bg", "Update password", "No password", "guessed", "own.example.com:993", "Test logins"]) expect(words).toContain(part);
});

it("the columns are chosen without showing passwords, once we know which they are", () => {
  const rows = [["Ali", "a@example.com", "fake-1"]];
  const page = renderToStaticMarkup(<Columns start={{ rows, header: false, mapping: [null, "address", "password"] }} pending={false} onBack={no} onDone={no} />);
  expect(page).toContain("a@example.com");
  expect(page).not.toContain("fake-1");
});

it("says what was saved, with links", () => {
  const page = renderToStaticMarkup(<Done skipped={2} onClose={no} result={{ created: 3, updated: 1, notSaved: 1, sites: [{ id: "s1", name: "Example", isNew: false, created: 3, updated: 1 }, { id: null, name: "vordal.bg", isNew: false, created: 0, updated: 0, error: "Already there." }] }} />);
  expect(page).toContain('href="/sites/s1/accounts"');
  expect(page.replace(/<[^>]*>/g, "")).toContain("3 created, 1 updated, 2 skipped, 1 not saved");
  expect(page).toContain("Already there.");
});
