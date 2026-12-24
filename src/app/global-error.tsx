"use client";

import RootError from "./error";
import { fonts } from "./fonts";
import "./globals.css";

/** The last resort: replaces the whole document. */
export default function GlobalError(props: { retry: () => void }) {
  return (
    <html lang="en" dir="ltr" className={fonts}>
      <body><title>Something went wrong</title><RootError {...props} /></body>
    </html>
  );
}
