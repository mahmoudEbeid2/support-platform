// Pure: the browser uses it too.
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** "@Rahma Ali". The longest name first, so "@Rahma Ali" is not "@Rahma". */
export function mentionPattern(names: string[]) {
  const known = [...new Set(names)].filter(Boolean).sort((a, b) => b.length - a.length);
  return known.length ? new RegExp(`(?<![\\p{L}\\p{N}._%+-])@(${known.map(escape).join("|")})(?![\\p{L}\\p{N}_])`, "giu") : null;
}

/** The ids of the people a text calls by name. */
export function findMentions(text: string, people: { id: string; name: string }[]) {
  // What is inside code is not said to anyone.
  const said = text.replace(/```[\s\S]*?(```|$)|`[^`\n]*`/g, " ");
  const names = [...said.matchAll(mentionPattern(people.map((p) => p.name)) ?? /$^/g)].map((m) => m[1]!.toLowerCase());
  return people.filter((p) => names.includes(p.name.toLowerCase())).map((p) => p.id);
}
