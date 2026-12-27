/** A page we can't look into. It says nothing about the site, so it is never a problem of the site. */
export class PageUnreadable extends Error {
  constructor(readonly why: string) {
    super(`Couldn't read this page: ${why}`);
    this.name = "PageUnreadable";
  }
}

/** Something else instead of what a page that can't be read would have told us. */
export async function readOr<T, F>(reading: Promise<T>, otherwise: F): Promise<T | F> {
  try {
    return await reading;
  } catch (err) {
    if (err instanceof PageUnreadable) return otherwise;
    throw err;
  }
}
