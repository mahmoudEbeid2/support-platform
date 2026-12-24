import { saveSiteRemindersAction, saveWorklogSettingsAction } from "@/modules/worklog/actions";
import type { WorklogSettings } from "@/modules/worklog/config";
import { SettingsForm } from "@/ui/form";
import { Card, Field, Input } from "@/ui/kit";

const text = (months: number) => (months ? `${months} month${months === 1 ? "" : "s"}` : "off");

/** For every site. */
export const WorklogSettingsCard = ({ settings }: { settings: WorklogSettings }) => (
  <Card title="Work log" hint="For every site, unless the site has its own">
    <SettingsForm action={saveWorklogSettingsAction} submit="Save work log settings">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Remind me if there's no design update for (months)" hint="0 is off. It shows as a warning on the site and on the dashboard."><Input name="designMonths" type="number" min={0} max={36} defaultValue={settings.designMonths} required /></Field>
        <Field label="Remind me if there's no technical update for (months)" hint="0 is off."><Input name="technicalMonths" type="number" min={0} max={36} defaultValue={settings.technicalMonths} required /></Field>
      </div>
    </SettingsForm>
  </Card>
);

/** For one site. */
export const SiteRemindersCard = ({ siteId, own, defaults }: { siteId: string; own: { designMonths: number | null; technicalMonths: number | null }; defaults: WorklogSettings }) => (
  <Card title="Work log reminders" hint="A warning when nothing was logged for this long">
    <SettingsForm action={saveSiteRemindersAction.bind(null, siteId)} submit="Save reminders" variant="secondary">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Months without a design update" hint={`Empty uses the default: ${text(defaults.designMonths)}. 0 is off.`}><Input name="designMonths" type="number" min={0} max={36} defaultValue={own.designMonths ?? ""} placeholder={String(defaults.designMonths)} /></Field>
        <Field label="Months without a technical update" hint={`Empty uses the default: ${text(defaults.technicalMonths)}. 0 is off.`}><Input name="technicalMonths" type="number" min={0} max={36} defaultValue={own.technicalMonths ?? ""} placeholder={String(defaults.technicalMonths)} /></Field>
      </div>
    </SettingsForm>
  </Card>
);
