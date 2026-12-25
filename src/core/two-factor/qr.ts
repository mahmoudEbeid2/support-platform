import { encode } from "uqr";

/** The dark squares as one SVG path, in a square of `size`. Drawn on the server, so the secret goes to no other service. */
export function qrPath(text: string) {
  const { data, size } = encode(text, { ecc: "M", border: 2 });
  return { size, path: data.flatMap((row, y) => row.flatMap((on, x) => (on ? [`M${x} ${y}h1v1h-1z`] : []))).join("") };
}
