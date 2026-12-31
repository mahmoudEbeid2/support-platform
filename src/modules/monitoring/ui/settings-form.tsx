import { saveMonitoringSettingsAction } from "@/modules/monitoring/actions";
import type { MonitoringSettings } from "@/modules/monitoring/config";
import { resolverLines, withoutRetired } from "@/modules/monitoring/spread/resolvers";
import { SettingsForm } from "@/ui/form";
import { Card, Field, Input, Textarea } from "@/ui/kit";

export const MonitoringSettingsCard = ({ settings }: { settings: MonitoringSettings }) => (
  <Card title="Monitoring" hint="For every site, unless the site has its own">
    <SettingsForm action={saveMonitoringSettingsAction} submit="Save monitoring settings" className="space-y-6">
      <fieldset className="space-y-3">
        <legend className="type-label text-fg">Uptime and speed</legend>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <Field label="Timeout (seconds)" hint="No answer in this time means down. 3 to 30.">
            <Input name="timeoutSeconds" type="number" min={3} max={30} defaultValue={settings.timeoutSeconds} required />
          </Field>
          <Field label="Slow after (seconds)" hint="Warns after 3 slow runs in a row.">
            <Input name="slowSeconds" type="number" min={0.5} max={30} step={0.5} defaultValue={settings.slowSeconds} required />
          </Field>
          <Field label="Retries" hint="Extra attempts, 15 seconds apart, before a new problem counts. 0 to 2.">
            <Input name="retries" type="number" min={0} max={2} defaultValue={settings.retries} required />
          </Field>
          <Field label="Sites at the same time" hint="5 to 30.">
            <Input name="concurrency" type="number" min={5} max={30} defaultValue={settings.concurrency} required />
          </Field>
          <Field label="Blocked alert after (minutes)" hint="Warns once when a site refuses our checks for this long. 5 to 1440.">
            <Input name="blockedAlertMinutes" type="number" min={5} max={1440} defaultValue={settings.blockedAlertMinutes} required />
          </Field>
        </div>
      </fieldset>
      <fieldset className="space-y-3">
        <legend className="type-label text-fg">Content</legend>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <Field label="Page size drop (%)" hint="Warns when the homepage is this much smaller than usual.">
            <Input name="pageSizeDropPercent" type="number" min={10} max={99} defaultValue={settings.pageSizeDropPercent} required />
          </Field>
          <Field label="Product drop (%)" hint="Alerts when a WooCommerce category loses more than this.">
            <Input name="wooDropPercent" type="number" min={1} max={99} defaultValue={settings.wooDropPercent} required />
          </Field>
          <Field label="Product drop (at least)" hint="Smaller losses are ignored, unless the category is empty or gone.">
            <Input name="wooMinDrop" type="number" min={1} max={1000} defaultValue={settings.wooMinDrop} required />
          </Field>
          <Field label="Sitemap pages per run" hint="Pages to open every hour, in turn, to see that they still work. 0 turns it off.">
            <Input name="sitemapSample" type="number" min={0} max={200} defaultValue={settings.sitemapSample} required />
          </Field>
          <Field label="Many missing pages (%)" hint="More missing pages than this part of the sitemap is one urgent alert.">
            <Input name="manyPagesPercent" type="number" min={1} max={99} defaultValue={settings.manyPagesPercent} required />
          </Field>
        </div>
      </fieldset>
      <fieldset className="space-y-3">
        <legend className="type-label text-fg">Renewals</legend>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <Field label="Expiry alerts (days before)" hint="For domains, SSL and renewals. After the date, one alert a day.">
            <Input name="expiryDays" className="num" defaultValue={settings.expiryDays.join(", ")} required />
          </Field>
        </div>
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="type-label text-fg">Overall health</legend>
        <p className="type-hint text-hint">The score on the dashboard starts at 100. Each open problem takes this many points off.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          {([["scoreCritical", "Critical", "Shown in red: a site is down, hidden from Google, something expired."], ["scoreWarning", "Warning", "Shown in amber."]] as const).map(([name, label, hint]) => (
            <Field key={name} label={label} hint={hint}><Input name={name} type="number" min={0} max={100} step={0.5} defaultValue={settings[name]} required /></Field>
          ))}
        </div>
      </fieldset>
      <Field label="DNS servers in other places" hint="One per line: place, name, address. Every site is compared with what they say, once a day.">
        <Textarea name="dnsResolvers" rows={8} className="num" defaultValue={resolverLines(withoutRetired(settings.dnsResolvers))} required />
      </Field>
      <Field label="Control URLs" hint="One per line. Checked when a site doesn't answer. If none of these answers either, the problem is our own network and the site isn't marked as down.">
        <Textarea name="controlUrls" rows={3} defaultValue={settings.controlUrls.join("\n")} required />
      </Field>
    </SettingsForm>
  </Card>
);
