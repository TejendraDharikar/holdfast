import type { DeploymentState } from "@holdfast/core";
import { describe, expect, it } from "vitest";
import { formatDuration, formatAgo } from "./time.ts";
import { toTrack } from "./track.ts";

const track = (...states: DeploymentState[]) =>
  toTrack(states.map((state, i) => ({ state, at: `t${i}` }))).map((stage) => stage.status);

describe("toTrack", () => {
  it.each<[string, DeploymentState[], string[]]>([
    ["waiting", ["queued"], ["current", "skipped", "skipped", "skipped", "skipped", "skipped"]],
    [
      "being watched",
      ["queued", "building", "starting", "checking", "watching"],
      ["done", "done", "done", "done", "current", "skipped"],
    ],
    [
      "live",
      ["queued", "building", "starting", "checking", "watching", "live"],
      ["done", "done", "done", "done", "done", "done"],
    ],
    [
      "rolled back",
      ["queued", "building", "starting", "checking", "watching", "rolled_back"],
      ["done", "done", "done", "done", "failed", "skipped"],
    ],
    [
      "failed to build",
      ["queued", "building", "build_failed"],
      ["done", "failed", "skipped", "skipped", "skipped", "skipped"],
    ],
    [
      "replaced while waiting",
      ["queued", "superseded"],
      ["done", "skipped", "skipped", "skipped", "skipped", "skipped"],
    ],
  ])("%s", (_name, states, expected) => {
    expect(track(...states)).toEqual(expected);
  });
});

describe("times", () => {
  it.each([
    [0, "0s"],
    [900, "0.9s"],
    [9_940, "9.9s"],
    [12_400, "12s"],
    [59_700, "1m 0s"],
    [131_000, "2m 11s"],
    [3_720_000, "1h 2m"],
  ])("formats %i ms as %s", (ms, text) => expect(formatDuration(ms)).toBe(text));

  it.each([
    [2_000, "just now"],
    [40_000, "40s ago"],
    [150_000, "2m ago"],
    [7_300_000, "2h ago"],
    [200_000_000, "2d ago"],
  ])("formats %i ms ago as %s", (ms, text) => expect(formatAgo(ms)).toBe(text));
});
