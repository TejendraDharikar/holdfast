"use client";

import { useEffect, useState } from "react";
import { formatAgo, formatDuration } from "../lib/time.ts";

/** The current time, updated every second. Undefined on the server, which has another clock. */
function useNow(): number | undefined {
  const [now, setNow] = useState<number>();
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function Ago({ at }: { at: string }) {
  const now = useNow();
  const exact = now === undefined ? undefined : new Date(at).toLocaleString();
  return (
    <time dateTime={at} title={exact} className="whitespace-nowrap">
      {now === undefined ? "\u00a0" : formatAgo(now - Date.parse(at))}
    </time>
  );
}

export function Duration({ from, to }: { from: string; to?: string | undefined }) {
  const now = useNow();
  const end = to === undefined ? now : Date.parse(to);
  return <span className="tabular-nums">{end === undefined ? "\u00a0" : formatDuration(end - Date.parse(from))}</span>;
}
