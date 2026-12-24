import { saveTicketSettingsAction } from "@/modules/tickets/actions";
import type { TicketSettings } from "@/modules/tickets/config";
import { SettingsForm } from "@/ui/form";
import { Card } from "@/ui/kit";

const LEVELS = [["critical", "Critical", "The site is down, or a domain is about to expire. Problems from monitoring also go to Telegram."], ["warning", "Warnings", "The site is slow, pages are missing, and the like."]] as const;

export const TicketSettingsCard = ({ settings }: { settings: TicketSettings }) => (
  <Card title="Tickets" hint="Problems that open a ticket by themselves. Each one opens only one, and closes it when it is over.">
    <SettingsForm action={saveTicketSettingsAction} submit="Save ticket settings">
      <div className="space-y-3">
        {LEVELS.map(([value, label, hint]) => (
          <label key={value} className="flex items-start gap-3">
            <input type="checkbox" name="autoSeverities" value={value} defaultChecked={settings.autoSeverities.includes(value)} className="mt-0.5 size-4" />
            <span><span className="type-label block">{label}</span><span className="type-hint block text-hint">{hint}</span></span>
          </label>
        ))}
      </div>
    </SettingsForm>
  </Card>
);
