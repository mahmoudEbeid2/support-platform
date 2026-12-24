"use client";

import { Archive, Building, CalendarClock, Ellipsis, Globe, Info, Pause, RefreshCw } from "lucide-react";
import { useState } from "react";
import { CommandPalette } from "@/ui/command";
import { ConfirmDialog, Dialog, Sheet } from "@/ui/dialog";
import { Button, Field, Input } from "@/ui/kit";
import { DropdownMenu, SelectMenu } from "@/ui/menu";
import { TabPanels } from "@/ui/tabs";
import { toast } from "@/ui/toast";
import { Tooltip } from "@/ui/tooltip";

/** Examples for /design. Nothing here changes data. */
export function DialogDemo({ kind }: { kind: "danger" | "form" | "sheet" }) {
  if (kind === "danger") {
    return (
      <ConfirmDialog trigger={<Button variant="danger">Danger</Button>} title="Archive example.com?" confirm="Archive" variant="danger" onConfirm={() => toast.success("Archived. This was only an example.")}>
        Its checks stop and it leaves the lists. The history stays.
      </ConfirmDialog>
    );
  }
  if (kind === "sheet") return <Sheet trigger={<Button variant="secondary">Open sheet</Button>} title="Menu"><p className="text-muted">The menu on a phone.</p></Sheet>;
  return (
    <Dialog trigger={<Button variant="secondary">Open dialog</Button>} title="Invite user" description="They get an email with a link.">
      <form className="space-y-4" onSubmit={(e) => e.preventDefault()}>
        <Field label="Email"><Input type="email" placeholder="name@example.com" /></Field>
        <Button type="submit">Send invitation</Button>
      </form>
    </Dialog>
  );
}

export function MenuDemo() {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <DropdownMenu
        trigger={<Button variant="secondary"><Ellipsis /> More</Button>}
        groups={[
          [{ label: "Pause", icon: Pause, onSelect: () => toast("Paused") }, { label: "Re-run discovery", icon: RefreshCw, onSelect: () => toast("Started") }],
          [{ label: "Archive", icon: Archive, danger: true, onSelect: () => setAsking(true) }],
        ]}
      />
      <ConfirmDialog open={asking} onOpenChange={setAsking} title="Archive example.com?" confirm="Archive" variant="danger" onConfirm={() => toast.success("Archived. This was only an example.")}>
        Its checks stop and it leaves the lists.
      </ConfirmDialog>
    </>
  );
}

export const TooltipDemo = () => (
  <Tooltip content="Opens on hover and on keyboard focus"><Button variant="ghost" size="icon" aria-label="More about this"><Info /></Button></Tooltip>
);

export const ToastDemo = () => (
  <div className="flex flex-wrap gap-3">
    <Button variant="secondary" onClick={() => toast.success("Saved")}>Success</Button>
    <Button variant="secondary" onClick={() => toast.warning("The last lookup failed")}>Warning</Button>
    <Button variant="secondary" onClick={() => toast.error("Something went wrong", { description: "Try again in a minute." })}>Error</Button>
  </div>
);

export function SelectDemo() {
  const [value, setValue] = useState("");
  return (
    <SelectMenu
      label="Status" value={value} onValueChange={setValue}
      options={[{ value: "", label: "Any status" }, { value: "down", label: "Down" }, { value: "slow", label: "Slow" }, { value: "working", label: "Working" }]}
    />
  );
}

export const PaletteDemo = () => (
  <CommandPalette
    className="w-56"
    groups={[
      { label: "Pages", items: [{ href: "/monitoring", label: "Monitoring", icon: Globe }, { href: "/renewals", label: "Renewals", icon: CalendarClock }, { href: "/clients", label: "Clients", icon: Building }] },
      { label: "Example sites", items: [{ href: "/sites", label: "Example shop", hint: "shop.example.com" }] },
    ]}
  />
);

export const TabsDemo = () => (
  <TabPanels label="Example" items={["Overview", "Uptime", "Renewals"].map((t) => ({ key: t, label: t, content: <p className="text-fg-2">{t} content.</p> }))} />
);
