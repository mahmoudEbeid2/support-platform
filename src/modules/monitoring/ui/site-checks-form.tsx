import type { ReactNode } from "react";
import { saveSiteChecksAction } from "@/modules/monitoring/actions";
import { CHECK_KEYS, HOURLY_KEYS, SETTINGS_META, type SettingKey } from "@/modules/monitoring/checks/meta";
import type { getSiteMonitoring } from "@/modules/monitoring/service";
import { SettingsForm } from "@/ui/form";
import { Card, Field, Input, Textarea } from "@/ui/kit";

type Data = Pick<Awaited<ReturnType<typeof getSiteMonitoring>>, "switches" | "config" | "defaults">;

export function SiteChecksForm({ siteId, data: { switches, config, defaults } }: { siteId: string; data: Data }) {
  const overrides: Partial<Record<SettingKey, ReactNode>> = {
    http: (
      <Field label="Timeout (seconds)">
        <Input name="timeoutSeconds" type="number" min={3} max={30} defaultValue={config.http.timeoutSeconds} placeholder={`Default: ${defaults.timeoutSeconds}`} />
      </Field>
    ),
    redirect: (
      <Field label="Allowed redirect hosts" hint="One per line. The site's own domain is always allowed.">
        <Textarea name="allowedHosts" rows={2} defaultValue={config.redirect.allowedHosts.join("\n")} />
      </Field>
    ),
    must_contain: (
      <Field label="Required text" hint="Exactly as it appears on the homepage, for example the shop's name in the footer.">
        <Input name="text" maxLength={500} defaultValue={config.must_contain.text} />
      </Field>
    ),
    slow: (
      <Field label="Slow after (seconds)">
        <Input name="slowSeconds" type="number" min={0.5} max={30} step={0.5} defaultValue={config.slow.slowSeconds} placeholder={`Default: ${defaults.slowSeconds}`} />
      </Field>
    ),
    sitemap: (
      <div className="grid grid-cols-2 gap-3">
        <Field label="Many missing pages (%)">
          <Input name="manyPagesPercent" type="number" min={1} max={99} defaultValue={config.sitemap.manyPagesPercent} placeholder={`Default: ${defaults.manyPagesPercent}`} />
        </Field>
        <Field label="Pages per run">
          <Input name="sitemapSample" type="number" min={0} max={200} defaultValue={config.sitemap.sitemapSample} placeholder={`Default: ${defaults.sitemapSample}`} />
        </Field>
      </div>
    ),
    woo: (
      <div className="grid grid-cols-2 gap-3">
        <Field label="Product drop (%)">
          <Input name="wooDropPercent" type="number" min={1} max={99} defaultValue={config.woo.wooDropPercent} placeholder={`Default: ${defaults.wooDropPercent}`} />
        </Field>
        <Field label="At least (products)">
          <Input name="wooMinDrop" type="number" min={1} max={1000} defaultValue={config.woo.wooMinDrop} placeholder={`Default: ${defaults.wooMinDrop}`} />
        </Field>
      </div>
    ),
    page_size: (
      <Field label="Drop (%)">
        <Input name="pageSizeDropPercent" type="number" min={10} max={99} defaultValue={config.page_size.pageSizeDropPercent} placeholder={`Default: ${defaults.pageSizeDropPercent}`} />
      </Field>
    ),
  };
  const group = (title: string, hint: string, keys: readonly string[]) => (
    <Card title={title} hint={hint}>
      <ul className="divide-y divide-line">
        {switches.filter((s) => keys.includes(s.key)).map(({ key, enabled }) => (
          <li key={key} className="grid gap-3 py-4 first:pt-0 last:pb-0 md:grid-cols-2">
            <label className="flex items-start gap-3">
              <input type="checkbox" name={`enabled.${key}`} defaultChecked={enabled} className="mt-1" />
              <span>
                <span className="type-label block">{SETTINGS_META[key].label}</span>
                <span className="type-hint block text-hint">{SETTINGS_META[key].hint}</span>
              </span>
            </label>
            {overrides[key]}
          </li>
        ))}
      </ul>
    </Card>
  );
  return (
    <SettingsForm action={saveSiteChecksAction.bind(null, siteId)} submit="Save check settings">
      {group("Every 5 minutes", "Is the site up, fast and as usual?", CHECK_KEYS)}
      {group("Every hour", "Domain, certificate, pages and products. Leave a number empty to use the one from the settings.", HOURLY_KEYS)}
    </SettingsForm>
  );
}
