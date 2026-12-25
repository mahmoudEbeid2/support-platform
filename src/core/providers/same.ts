/** Lower case, without accents or the Turkish dotless i. */
export const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("ı", "i").trim();
/** "Foo, Inc." and "FOO INC" are the same company. */
const key = (s: string) => fold(s).replace(/[^\p{L}\p{N}]+/gu, "");
export const sameName = (a: string, b: string) => key(a) === key(b);
