import { Lock } from "lucide-react";
import { CATEGORY_LABELS, CHANNEL_LABELS, CHANNELS } from "@/core/notifications/categories";
import type { listMutes } from "@/core/notifications/rules/service";
import { Card } from "@/ui/kit";
import { NewsIcon } from "@/ui/news";
import { MuteSwitch } from "../admin/settings/notifications/channel-switch";

export function PreferencesCard({ items }: { items: Awaited<ReturnType<typeof listMutes>> }) {
  return (
    <Card title="Notifications" hint="Switch off what you don't want. An admin decides what is sent to you in the first place">
      <div className="overflow-x-auto">
        <table className="w-full [&_td]:border-t [&_td]:border-line [&_td]:py-3">
          <thead><tr><th scope="col" className="sr-only">About</th>{CHANNELS.map((c) => <th key={c} scope="col" className="type-label w-24 pb-2 text-start text-muted max-sm:w-18">{CHANNEL_LABELS[c]}</th>)}</tr></thead>
          <tbody>
            {items.map(({ category, fixed, muted }) => (
              <tr key={category}>
                <td className="pe-4">
                  <p className="type-label flex items-center gap-2"><NewsIcon category={category} /> {CATEGORY_LABELS[category].label}{fixed && <Lock size={12} aria-label="Always on" className="text-hint" />}</p>
                  <p className="type-hint text-hint max-sm:hidden">{CATEGORY_LABELS[category].hint}{category === "uptime" && ". Critical ones always arrive"}</p>
                </td>
                {CHANNELS.map((c) => <td key={c}><MuteSwitch category={category} label={CATEGORY_LABELS[category].label} channel={c} muted={muted.includes(c)} fixed={fixed} /></td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
