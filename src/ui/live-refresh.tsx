"use client";

import { useEffect, useState } from "react";
import { AutoRefresh } from "./auto-refresh";
import { relativeTime } from "./format";
import { Numbers } from "./kit";

/** Loads new data every minute and says how old the current data is. `at` changes with every load. */
export function LiveRefresh({ at, seconds = 60 }: { at: string; seconds?: number }) {
  // Counted from when the data arrived here, so a wrong clock on this computer doesn't matter.
  const [age, setAge] = useState({ at, ms: 0 });
  useEffect(() => {
    const start = Date.now();
    const timer = setInterval(() => setAge({ at, ms: Date.now() - start }), 10_000);
    return () => clearInterval(timer);
  }, [at]);
  const ms = age.at === at ? age.ms : 0;
  return (
    <p className="type-hint text-hint">
      <AutoRefresh seconds={seconds} />
      Updated <Numbers>{relativeTime(new Date(0), new Date(ms))}</Numbers>
    </p>
  );
}
