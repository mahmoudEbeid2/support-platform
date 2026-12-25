/** Another site must not do anything with the cookies of someone who visits it. */
export const sameOrigin = (req: Request) => {
  const from = req.headers.get("sec-fetch-site");
  if (from) return from === "same-origin";
  const origin = req.headers.get("origin");
  return !!origin && URL.canParse(origin) && new URL(origin).host === req.headers.get("host");
};
