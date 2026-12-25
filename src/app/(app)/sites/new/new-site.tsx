"use client";

import { LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Discovery } from "@/core/sites/discovery";
import { Card, Field, Input, Notice, textLink } from "@/ui/kit";
import { SiteForm, type SiteFormProps } from "../site-form";

type Result = { domain: string; discovery: Discovery };
const WAIT_MS = 600;
/** Good enough to start looking. The server decides. */
const LOOKS_RIGHT = /^(?:https?:\/\/)?(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+\p{L}[\p{L}\p{N}-]+\.?(?:[/?#:].*)?$/iu;

export function NewSite(options: Pick<SiteFormProps, "clients" | "people" | "internal" | "timezone">) {
  const [input, setInput] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [looking, setLooking] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const run = useRef<AbortController>(undefined);
  const stop = () => {
    clearTimeout(timer.current);
    run.current?.abort();
  };
  useEffect(() => () => { clearTimeout(timer.current); run.current?.abort(); }, []);

  const look = async (domain: string) => {
    stop();
    const mine = (run.current = new AbortController());
    setError("");
    setLooking(true);
    try {
      const res = await fetch("/api/sites/discover", { method: "POST", body: domain, signal: mine.signal });
      const r = (await res.json()) as Result | { error: string };
      if (mine.signal.aborted) return;
      if ("error" in r) setError(r.error);
      else setResult(r);
    } catch {
      if (mine.signal.aborted) return;
      setError("We couldn't look it up. Check your connection and run it again.");
    }
    setLooking(false);
  };
  const change = (value: string) => {
    stop();
    setInput(value);
    setError("");
    setLooking(false);
    const domain = value.trim();
    // What was found belongs to the domain before.
    setResult(null);
    if (LOOKS_RIGHT.test(domain)) timer.current = setTimeout(() => void look(domain), WAIT_MS);
  };
  const again = !looking && (result || error) && LOOKS_RIGHT.test(input.trim());
  const d = result?.discovery;
  return (
    <div className="space-y-4">
      <Card className="max-w-4xl">
        <form className="max-w-lg space-y-3" onSubmit={(e) => { e.preventDefault(); if (input.trim()) void look(input.trim()); }}>
          <Field label="Domain" hint="We look up the platform, WooCommerce, the sitemap and the expiry dates by ourselves. You review them before saving.">
            <Input value={input} onChange={(e) => change(e.target.value)} placeholder="example.com" autoFocus autoCapitalize="none" autoCorrect="off" spellCheck={false} required />
          </Field>
          {error && <Notice tone="error">{error}</Notice>}
          <div className="type-hint flex min-h-5 flex-wrap items-center gap-x-3 text-muted">
            <p role="status" className="flex items-center gap-2">
              {looking ? <><LoaderCircle size={14} aria-hidden className="animate-spin motion-reduce:animate-none" /> Looking it up. This can take up to a minute.</> : result ? "Found. Review it below." : ""}
            </p>
            {again && <button type="button" className={`${textLink} rounded-control`} onClick={() => void look(input.trim())}>Run again</button>}
          </div>
        </form>
      </Card>
      {result && d && (
        <SiteForm
          key={result.domain}
          {...options}
          discovery={d}
          values={{
            name: (d.title ?? result.domain).slice(0, 120), domain: result.domain, url: d.url, clientId: null, sitemapUrl: d.sitemapUrl,
            platform: d.platform, hasWoocommerce: d.hasWoocommerce, externalId: null, notes: "", links: [], access: [],
          }}
        />
      )}
    </div>
  );
}
