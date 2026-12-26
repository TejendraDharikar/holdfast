import { describe, expect, it } from "vitest";
import {
  assertTransition,
  canTransition,
  DEPLOYMENT_STATES,
  isFinished,
} from "./deployment-state.ts";
import { DomainError } from "./errors.ts";

// Written out separately from the table in the code, so a wrong edit there fails a test here.
const ALLOWED = new Set([
  "queued -> building",
  "queued -> superseded",
  "building -> starting",
  "building -> build_failed",
  "starting -> checking",
  "starting -> release_failed",
  "checking -> watching",
  "checking -> release_failed",
  "watching -> live",
  "watching -> rolled_back",
  "watching -> release_failed",
  "live -> superseded",
]);

const PAIRS = DEPLOYMENT_STATES.flatMap((from) => DEPLOYMENT_STATES.map((to) => ({ from, to })));

describe("deployment state machine", () => {
  it.each(PAIRS)("$from -> $to", ({ from, to }) => {
    const allowed = ALLOWED.has(`${from} -> ${to}`);
    expect(canTransition(from, to)).toBe(allowed);
    if (allowed) expect(() => assertTransition(from, to)).not.toThrow();
    else expect(() => assertTransition(from, to)).toThrow(DomainError);
  });

  it("finishes only in superseded or a failure", () => {
    expect(DEPLOYMENT_STATES.filter(isFinished)).toEqual([
      "superseded",
      "build_failed",
      "release_failed",
      "rolled_back",
    ]);
  });
});
