"use client";

import { CircleX, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { createSiteAction, updateSiteAction } from "@/core/sites/actions";
import { LIFECYCLE_LABELS, LINK_TYPES, STAGES, type LinkType } from "@/core/sites/constants";
import type { Discovery } from "@/core/sites/discovery";
import { ActionForm } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { Badge, Button, Card, Details, Field, Input, Notice, Numbers, Select, Textarea } from "@/ui/kit";
import { platformName } from "@/ui/platform";
import { PeopleEditor, type SitePerson } from "./people-editor";

export interface SiteFormValues {
  name: string; domain: string; url: string; clientId: string | null; sitemapUrl: string | null;
  platform: "wordpress" | "other" | null; hasWoocommerce: boolean; externalId: string | null; notes: string;
  links: { type: LinkType; label: string; url: string; color: string | null }[];
  access: SitePerson[];
}

export interface SiteFormProps {
  siteId?: string;
  values: SiteFormValues;
  discovery: Discovery | null;
  /** Null hides the field: this user can't change it. */
  clients: { id: string; name: string }[] | null;
  people: { id: string; name: string; email: string }[] | null;
  internal: boolean;
  timezone: string;
}

const DEFAULT_COLOR = "#1f6b45";
const pretty = (s: string) => s.replace("_", " ").replace(/^./, (c) => c.toUpperCase());

function Findings({ d, timezone, onApply }: { d: Discovery; timezone: string; onApply?: () => void }) {
  const date = (v: string | null) => (v ? <Numbers>{formatDate(v, timezone, false)}</Numbers> : "Not found");
  return (
    <Card title="What we found" actions={onApply && <Button variant="secondary" onClick={onApply}>Use these values</Button>}>
      <Details
        items={[
          ["Homepage", d.reachable ? <>{d.url} <Badge tone={d.httpStatus && d.httpStatus < 400 ? "ok" : "warn"} className="ms-1">HTTP <span className="num">{d.httpStatus}</span></Badge></> : <Badge tone="bad" icon={CircleX}>Didn&apos;t answer</Badge>],
          ["Platform", platformName(d)],
          ["Sitemap", d.sitemapUrl ?? "Not found"],
          ["Domain expires", date(d.domainExpiresAt)],
          ["SSL expires", date(d.sslValidTo)],
        ]}
      />
      {d.warnings.length > 0 && <div className="mt-3 space-y-2">{d.warnings.map((w) => <Notice key={w} tone="warn">{w}</Notice>)}</div>}
    </Card>
  );
}

export function SiteForm({ siteId, values, discovery, clients, people, internal, timezone }: SiteFormProps) {
  const [found, setFound] = useState({
    url: values.url, sitemapUrl: values.sitemapUrl ?? "", platform: values.platform ?? "", hasWoocommerce: values.hasWoocommerce,
  });
  // Stable keys, so removing a row doesn't shift what was typed in the others.
  const [links, setLinks] = useState(() => values.links.map((l, key) => ({ ...l, key })));
  const [access, setAccess] = useState(values.access);
  const setLink = (key: number, change: Partial<SiteFormValues["links"][number]>) =>
    setLinks(links.map((l) => (l.key === key ? { ...l, ...change } : l)));
  const addLink = () =>
    setLinks([...links, { key: Math.max(-1, ...links.map((l) => l.key)) + 1, type: "design", label: "", url: "", color: null }]);
  // On the new-site page the first findings are in the form already. Looking again brings others.
  const [first] = useState(discovery);
  const canApply = !!discovery?.reachable && (!!siteId || discovery !== first);
  const apply = () =>
    discovery &&
    setFound({
      url: discovery.url,
      sitemapUrl: discovery.sitemapUrl ?? found.sitemapUrl,
      platform: discovery.platform ?? found.platform,
      hasWoocommerce: discovery.hasWoocommerce,
    });

  return (
    <div className="max-w-4xl space-y-4">
      {discovery && <Findings d={discovery} timezone={timezone} onApply={canApply ? apply : undefined} />}
      <ActionForm action={siteId ? updateSiteAction.bind(null, siteId) : createSiteAction} submit={siteId ? "Save changes" : "Add site"} className="space-y-4">
        <input type="hidden" name="discovery" value={JSON.stringify(siteId ? null : discovery)} />
        <input type="hidden" name="links" value={JSON.stringify(links.map(({ type, label, url, color }) => ({ type, label, url, color })))} />
        <input type="hidden" name="access" value={JSON.stringify(access)} />
        <Card title="Site">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" hint={discovery?.title && discovery.title !== values.name ? `The title of its page: ${discovery.title}` : undefined}><Input name="name" defaultValue={values.name} maxLength={120} required /></Field>
            {siteId ? <Field label="Domain"><Input name="domain" defaultValue={values.domain} required /></Field> : <input type="hidden" name="domain" value={values.domain} />}
            <Field label="URL"><Input name="url" type="url" value={found.url} onChange={(e) => setFound({ ...found, url: e.target.value })} required /></Field>
            <Field label="Sitemap URL"><Input name="sitemapUrl" type="url" value={found.sitemapUrl} onChange={(e) => setFound({ ...found, sitemapUrl: e.target.value })} /></Field>
            <Field label="Platform">
              <Select name="platform" value={found.platform} onChange={(e) => setFound({ ...found, platform: e.target.value as typeof found.platform })}>
                <option value="">Unknown</option>
                <option value="wordpress">WordPress</option>
                <option value="other">Other</option>
              </Select>
            </Field>
            {clients && (
              <Field label="Client">
                <Select name="clientId" defaultValue={values.clientId ?? ""}>
                  <option value="">No client</option>
                  {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </Field>
            )}
            {!siteId && (
              <Field label="Stage" hint="Only live sites alert about uptime, speed and content.">
                <Select name="stage" defaultValue="live">
                  {[...STAGES].reverse().map((s) => <option key={s} value={s}>{LIFECYCLE_LABELS[s]}</option>)}
                </Select>
              </Field>
            )}
            <label className="flex items-center gap-2 sm:self-end sm:pb-2">
              <input type="checkbox" name="hasWoocommerce" checked={found.hasWoocommerce} onChange={(e) => setFound({ ...found, hasWoocommerce: e.target.checked })} />
              This site is a WooCommerce shop
            </label>
            {internal && <Field label="External ID"><Input name="externalId" defaultValue={values.externalId ?? ""} /></Field>}
          </div>
        </Card>

        {internal && (
          <Card title="Notes and links" hint="Only for the team" actions={<Button variant="secondary" onClick={addLink}><Plus /> Add link</Button>}>
            <div className="space-y-3">
              <Field label="Internal notes"><Textarea name="notes" defaultValue={values.notes} /></Field>
              {links.map((l) => (
                <div key={l.key} className="flex flex-wrap items-center gap-2">
                  <Select
                    aria-label="Link type" className="w-auto" value={l.type}
                    onChange={(e) => {
                      const type = e.target.value as LinkType;
                      setLink(l.key, { type, color: type === "custom" ? (l.color ?? DEFAULT_COLOR) : l.color });
                    }}
                  >
                    {LINK_TYPES.map((t) => <option key={t} value={t}>{pretty(t)}</option>)}
                  </Select>
                  <Input aria-label="Link label" className="w-40" placeholder="Label" maxLength={80} value={l.label} onChange={(e) => setLink(l.key, { label: e.target.value })} />
                  <Input aria-label="Link URL" className="w-auto min-w-56 flex-1" type="url" placeholder="https://…" value={l.url} onChange={(e) => setLink(l.key, { url: e.target.value })} required />
                  {l.type === "custom" && (
                    <input aria-label="Link color" type="color" className="h-9 w-11 rounded-control border border-line-strong bg-surface-2 p-1" value={l.color ?? DEFAULT_COLOR} onChange={(e) => setLink(l.key, { color: e.target.value })} />
                  )}
                  <Button variant="ghost" size="icon" aria-label="Remove link" onClick={() => setLinks(links.filter((x) => x.key !== l.key))}><Trash2 /></Button>
                </div>
              ))}
            </div>
          </Card>
        )}

        {internal && people && (
          <Card title="People" hint="Who looks after what. Alerts and new tickets of this site go to them.">
            <PeopleEditor access={access} onChange={setAccess} people={people} />
          </Card>
        )}
      </ActionForm>
    </div>
  );
}
