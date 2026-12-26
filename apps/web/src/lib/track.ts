import type { DeploymentState } from "@holdfast/core";
import type { TimelineEntry } from "@holdfast/api/types";

export const STAGES = [
  { state: "queued", label: "Queued" },
  { state: "building", label: "Build" },
  { state: "starting", label: "Start" },
  { state: "checking", label: "Check" },
  { state: "watching", label: "Watch" },
  { state: "live", label: "Live" },
] as const satisfies { state: DeploymentState; label: string }[];

export interface TrackStage {
  label: string;
  status: "done" | "current" | "failed" | "skipped";
  startedAt?: string;
  /** Missing while the stage is still going on. */
  endedAt?: string;
}

const FAILURES: readonly DeploymentState[] = ["build_failed", "release_failed", "rolled_back"];

/** Turns a deployment's history into the six stages every release goes through. */
export function toTrack(timeline: readonly TimelineEntry[]): TrackStage[] {
  return STAGES.map(({ state, label }) => {
    const index = timeline.findIndex((entry) => entry.state === state);
    const entry = timeline[index];
    if (!entry) return { label, status: "skipped" };
    const next = timeline[index + 1];
    if (next) {
      const status = FAILURES.includes(next.state) ? "failed" : "done";
      return { label, status, startedAt: entry.at, endedAt: next.at };
    }
    return { label, status: state === "live" ? "done" : "current", startedAt: entry.at };
  });
}
