// Pure: the browser uses it too.
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** "@Rahma Ali". The longest name first, so "@Rahma Ali" is not "@Rahma". */
export function mentionPattern(names: string[]) {
  const known = [...new Set(names)].filter(Boolean).sort((a, b) => b.length - a.length);
  return known.length ? new RegExp(`(?<![\\p{L}\\p{N}._%+-])@(${known.map(escape).join("|")})(?![\\p{L}\\p{N}_])`, "giu") : null;
}
