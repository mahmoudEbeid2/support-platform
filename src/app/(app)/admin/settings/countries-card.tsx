import type { SecretView } from "@/core/settings/sending";
import { saveCountriesAction } from "@/modules/monitoring/actions";
import type { MonitoringSettings } from "@/modules/monitoring/config";
import { SettingsForm } from "@/ui/form";
import { Card, Field, Select, Switch } from "@/ui/kit";
import { SecretField } from "./sending-parts";

/** Only for Owners: it tells another service which sites we look after. */
export const CountriesCard = ({ on, provider, token, locked }: { on: boolean; provider: MonitoringSettings["reachProvider"]; token: SecretView; locked: boolean }) => (
  <Card title="Look from other countries" hint="Opens a site from Egypt, Turkey, Malaysia, Germany, the UK, the USA, the UAE and Singapore when someone asks where it works">
    <SettingsForm action={saveCountriesAction} submit="Save">
      <div className="flex items-start gap-3">
        <Switch id="external-check" name="externalCheck" defaultChecked={on} aria-describedby="external-check-hint" />
        <div className="space-y-1">
          <label htmlFor="external-check" className="type-label cursor-pointer">Use a service with servers in other countries</label>
          <p id="external-check-hint" className="type-hint text-hint">It gets the address of the site, and nothing else. Without it, only our server opens the site.</p>
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Service" hint="Globalping doesn't list its results anywhere. Anyone with the link can open a report of check-host.net.">
          <Select name="reachProvider" defaultValue={provider}><option value="globalping">Globalping</option><option value="check-host">check-host.net</option></Select>
        </Field>
        <SecretField label="Globalping token" name="globalping_token" view={token} locked={locked} hint="Optional. It allows more checks in an hour" />
      </div>
    </SettingsForm>
  </Card>
);
