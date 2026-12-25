// Makes the app icons and the web manifest from the color tokens. Run it again when the brand color changes: npm run icons
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import sharp from "sharp";

const css = readFileSync("src/app/globals.css", "utf8");
const token = (name) => {
  const value = css.match(new RegExp(`--${name}: ([^;]+);`))[1];
  const link = value.match(/^var\(--([\w-]+)\)$/);
  return link ? token(link[1]) : value;
};
const [bg, brand, ink, dot] = ["bg", "brand", "on-brand", "bad"].map(token);

/** An S, drawn, so it doesn't depend on the fonts of a computer. */
const letter = (color, width = 9) => `<path d="M67 34C63 26 55 23 49 23C39 23 32 28.5 32 36.5C32 55 68 45 68 63.5C68 72 60 77 50 77C42 77 35 74 31 66" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round"/>`;
const svg = (inside) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${inside}</svg>`);
const rounded = `<rect width="100" height="100" rx="24" fill="${brand}"/>${letter(ink)}`;
/** Phones cut their own shape out of it, so the letter keeps away from the edge. */
const full = `<rect width="100" height="100" fill="${brand}"/><g transform="translate(16 16) scale(.68)">${letter(ink, 10)}</g>`;

mkdirSync("public/icons", { recursive: true });
const files = {
  "icon-48": [48, svg(rounded)],
  "icon-48-dot": [48, svg(`${rounded}<circle cx="78" cy="22" r="22" fill="${dot}" stroke="${bg}" stroke-width="7"/>`)],
  "icon-192": [192, svg(rounded)],
  "icon-512": [512, svg(rounded)],
  "maskable-512": [512, svg(full)],
  "apple-180": [180, svg(full)],
  // Android only looks at the shape of this one.
  "badge-96": [96, svg(letter("white", 13))],
};
for (const [name, [size, image]] of Object.entries(files)) await sharp(image, { density: (72 * size) / 100 * 2 }).resize(size, size).png().toFile(`public/icons/${name}.png`);

const icon = (name, size, purpose) => ({ src: `/icons/${name}.png`, sizes: `${size}x${size}`, type: "image/png", purpose });
const manifest = {
  id: "/", name: "Support", short_name: "Support", description: "Sites, monitoring, tickets and accounts of the team",
  start_url: "/", scope: "/", display: "standalone", background_color: bg, theme_color: bg, lang: "en", dir: "ltr",
  icons: [icon("icon-192", 192, "any"), icon("icon-512", 512, "any"), icon("maskable-512", 512, "maskable")],
};
writeFileSync("src/app/manifest.webmanifest", `${JSON.stringify(manifest, null, 2)}\n`);
