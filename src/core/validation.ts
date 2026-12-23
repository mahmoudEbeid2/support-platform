import { z } from "zod";

export const email = z.string().trim().toLowerCase().pipe(z.email("Enter a valid email"));
export const uuid = z.uuid();
/** Form fields send "" for "nothing selected". */
export const emptyToNull = (v: unknown) => (v === "" || v === undefined ? null : v);
export const optionalUuid = z.preprocess(emptyToNull, z.uuid().nullable());
export const optionalText = z.preprocess(emptyToNull, z.string().trim().max(500).nullable());
/** Only http(s): a `javascript:` link would run in a teammate's browser. */
export const httpUrl = z.string().trim().max(2000).pipe(z.url({ protocol: /^https?$/, error: "Enter a full http(s) URL" }));
export const optionalHttpUrl = z.preprocess(emptyToNull, httpUrl.nullable());
export const password = z.string().min(10, "Use at least 10 characters").max(200);
export const isUuid = (v: string) => uuid.safeParse(v).success;
