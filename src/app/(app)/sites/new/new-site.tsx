"use client";

import { useState, useTransition } from "react";
import { discoverAction } from "@/core/sites/actions";
import type { Discovery } from "@/core/sites/discovery";
import { Button, Card, Field, Input, Notice } from "@/ui/kit";
import { SiteForm, type SiteFormProps } from "../site-form";

type Result = { domain: string; discovery: Discovery };

export function NewSite(options: Pick<SiteFormProps, "clients" | "people" | "internal" | "timezone">) {
  const [domain, setDomain] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();

  if (result) {
    const d = result.discovery;
    return (
      <SiteForm
        {...options}
        discovery={d}
        values={{
          name: (d.title ?? result.domain).slice(0, 120), domain: result.domain, url: d.url, clientId: null, sitemapUrl: d.sitemapUrl,
          platform: d.platform, hasWoocommerce: d.hasWoocommerce, externalId: null, notes: "", links: [], access: [],
        }}
      />
    );
  }
  return (
    <Card className="max-w-lg">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          setError("");
          start(async () => {
            const r = await discoverAction(domain);
            start(() => ("error" in r ? setError(r.error) : setResult(r)));
          });
        }}
      >
        <Field label="Domain" hint="We look up the platform, WooCommerce, the sitemap and the expiry dates. You review them before saving.">
          <Input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="example.com" autoFocus required />
        </Field>
        {error && <Notice tone="error">{error}</Notice>}
        <Button type="submit" disabled={pending}>{pending ? "Looking it up…" : "Continue"}</Button>
        <p role="status" className="type-hint text-hint">{pending && "This can take up to a minute."}</p>
      </form>
    </Card>
  );
}
