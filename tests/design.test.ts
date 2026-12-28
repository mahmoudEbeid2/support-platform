import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SRC = new URL("../src/", import.meta.url);
const TOKENS = "app/globals.css";
const read = (file: string) => readFileSync(new URL(file, SRC), "utf8");
const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .map((f) => f.replaceAll("\\", "/"))
  .filter((f) => /\.(tsx?|css)$/.test(f) && f !== TOKENS);

/** Raw colors that can't be tokens. The exact values, so nothing else gets through in the same file. */
const ALLOWED: Record<string, string[]> = {
  // Mail programs don't know CSS variables.
  "core/notifications/email/template.ts": [
    "#050506", "#0b6b41", "#141519", "#18181b", "#2a2c33", "#3dd68c", "#3f3f46", "#4fd1e8", "#52525b", "#5b3fd6", "#5e616b", "#63636b", "#8a5300", "#9a9ea7", "#9b7bff", "#b42318", "#b4b7bf", "#b9a4ff", "#d8f7e7", "#e4e4e7", "#f0508c", "#f1f1f3", "#f4f4f5", "#f5b544", "#fdf0d0", "#fee4e2", "#ff5f57", "#ff8a3d", "#ffffff",
  ],
  // The first value of a color picker for a site's brand color: data, not our look.
  "app/(app)/sites/site-form.tsx": ["#1f6b45"],
};

const HEX = /(?<![\w&/])#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})(?![\w-])/gi;
const COLOR_FUNCTION = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/gi;
/** `text-[#fff]`, `bg-[red]`, `border-[var(--x)]`, `bg-(--x)`. Sizes such as `text-[11px]` are fine. */
const ARBITRARY =
  /\b(?:bg|text|border(?:-[xytrblse])?|outline|ring(?:-offset)?|divide|fill|stroke|from|via|to|accent|caret|decoration|placeholder|shadow)-(?:\[(?!(?:length|calc|clamp|min|max)\b)[a-z#(][^\]\s]*\]|\((?:color:)?--[^)\s]+\))/gi;

const rawColors = (text: string) => [HEX, COLOR_FUNCTION, ARBITRARY].flatMap((r) => text.match(r) ?? []);

describe("colors", () => {
  it("come only from the tokens in globals.css", () => {
    const found = files.flatMap((f) => rawColors(read(f)).filter((c) => !ALLOWED[f]?.includes(c)).map((c) => `src/${f}: ${c}`));
    expect(found, "Use a token from src/app/globals.css instead").toEqual([]);
  });
  it.each([
    "text-[#fff]", 'color: "#0D0E11"', "#fffa", "bg-[#0d0e11cc]", "hover:bg-[red]", "border-s-[var(--bad)]", "bg-(--brand)", "fill-[rgb(1,2,3)]", "rgba(0,0,0,.5)", "oklch(0.7 0.1 200)",
  ])("the check catches %s", (text) => expect(rawColors(text)).not.toEqual([]));
  it.each([
    "text-[11px]", "border-[1.5px]", "bg-surface-1", 'href="#dns"', "/monitoring#sitemap", "&#39;", "var(--ok)", "grid-cols-[minmax(7rem,auto)_1fr]", "#1 of 3", "text-[length:var(--x)]",
  ])("the check lets %s pass", (text) => expect(rawColors(text)).toEqual([]));
});

it("layout uses start and end, so Arabic can come later", () => {
  const physical = /(?<=[\s"'`:])-?(?:(?:ml|mr|pl|pr|left|right|scroll-ml|scroll-mr)-[\w[(./-]+|text-(?:left|right)|border-[lr](?:-[\w-]+)?|rounded-(?:[lr]|tl|tr|bl|br)(?:-[\w-]+)?)(?=[\s"'`])/g;
  const found = files.filter((f) => f.endsWith(".tsx")).flatMap((f) => (read(f).match(physical) ?? []).map((c) => `src/${f}: ${c}`));
  expect(found).toEqual([]);
});

it("every number style uses the mono font, the health score too", () => {
  const css = read(TOKENS);
  for (const style of ["type-display", "type-number", "num"]) expect(css.match(new RegExp(`@utility ${style} \\{[^}]*`))![0]).toContain("var(--font-jetbrains)");
});

describe("contrast", () => {
  type Rgb = number[];
  const css = read(TOKENS);
  const color = (name: string): Rgb => {
    const value = css.match(new RegExp(`--${name}: ([^;]+);`))![1]!;
    if (value.startsWith("#")) return [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16));
    const link = value.match(/^var\(--([\w-]+)\)$/);
    if (link) return color(link[1]!);
    const [, base, percent, other] = value.match(/^color-mix\(in srgb, var\(--([\w-]+)\) (\d+)%, (?:var\(--)?([\w-]+)\)?\)$/)!;
    const [a, b, p] = [color(base!), other === "white" ? [255, 255, 255] : color(other!), Number(percent) / 100];
    return a.map((v, i) => v * p + b[i]! * (1 - p));
  };
  const light = (c: Rgb) => {
    const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => {
    const [hi, lo] = [light(color(a)), light(color(b))].sort((x, y) => y - x) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
  };
  const SURFACES = ["bg", "surface-1", "surface-2", "surface-3"];
  const TINTS = ["ok", "warn", "bad", "off", "cat-uptime", "cat-speed", "cat-renewals", "cat-content"];
  it.each([
    ...["text", "text-2", "text-muted"].flatMap((t) => SURFACES.map((s) => [t, s])),
    ...["bg", "surface-1", "surface-2"].map((s) => ["text-hint", s]),
    ...SURFACES.map((s) => ["brand", s]),
    ["on-brand", "brand"],
    ...TINTS.map((t) => [`${t}-text`, `${t}-bg`]),
  ])("%s on %s is readable (4.5:1)", (text, surface) => expect(ratio(text!, surface!)).toBeGreaterThanOrEqual(4.5));
  it("the SSL ring looks different from the Domain ring", () => expect(ratio("cat-renewals-light", "cat-renewals")).toBeGreaterThanOrEqual(1.8));
  // Icons and chart bars.
  it.each(TINTS.filter((t) => t !== "off").map((t) => [t]))("%s is visible on a card (3:1)", (t) => expect(ratio(t, "surface-1")).toBeGreaterThanOrEqual(3));
});
