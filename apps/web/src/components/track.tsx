import type { TimelineEntry } from "@holdfast/api/types";
import { toTrack, type TrackStage } from "../lib/track.ts";
import { Duration } from "./times.tsx";

const LOOKS: Record<TrackStage["status"], { bar: string; text: string; word: string }> = {
  done: { bar: "bg-good", text: "text-ink", word: "done" },
  current: { bar: "bg-busy breathe", text: "text-busy", word: "in progress" },
  failed: { bar: "bg-bad", text: "text-bad", word: "failed" },
  skipped: { bar: "bg-line", text: "text-muted", word: "not reached" },
};

/** Where a release is, and how long each stage took. */
export function Track({ timeline }: { timeline: TimelineEntry[] }) {
  return (
    <ol className="grid grid-cols-3 gap-x-2 gap-y-5 sm:grid-cols-6">
      {toTrack(timeline).map(({ label, status, startedAt, endedAt }) => {
        const look = LOOKS[status];
        const showTime = startedAt !== undefined && (label !== "Live" || endedAt !== undefined);
        return (
          <li key={label}>
            <div className={`h-1.5 rounded-full ${look.bar}`} />
            <p className={`mt-2 font-medium ${look.text}`}>
              {label}
              <span className="sr-only"> ({look.word})</span>
            </p>
            <p className="text-sm text-muted">
              {showTime ? <Duration from={startedAt} to={endedAt} /> : status === "skipped" ? "–" : "\u00a0"}
            </p>
          </li>
        );
      })}
    </ol>
  );
}
