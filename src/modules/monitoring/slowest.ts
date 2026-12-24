/** The bars that stand out: clearly above the average, and always the slowest one. */
export function slowest(values: (number | null)[]) {
  const known = values.filter((v) => v !== null);
  if (!known.length) return [];
  const [mean, max] = [known.reduce((a, b) => a + b, 0) / known.length, Math.max(...known)];
  return values.flatMap((v, i) => (v !== null && (v === max || v > mean * 1.5) ? [i] : []));
}
