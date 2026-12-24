"use client";

import AppError from "./(app)/error";

/** When the layout around the pages fails too, for example without a database. */
export default function RootError(props: { retry: () => void }) {
  return <main className="flex min-h-dvh items-center justify-center p-4"><AppError {...props} /></main>;
}
