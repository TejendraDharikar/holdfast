import { describe, expect, it } from "vitest";
import { judgeStartup, judgeWatch } from "./health-policy.ts";

const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1) + seconds * 1000);

/** "..x" is two good checks, then a failed one. They are 10 seconds apart and end at `endsAt`. */
const checks = (pattern: string, endsAt: number) =>
  [...pattern].map((c, i) => ({ at: at(endsAt - (pattern.length - 1 - i) * 10), ok: c === "." }));

describe("judgeStartup (60s limit, 2 good checks in a row)", () => {
  it.each([
    ["no checks yet", "", 0, "wait"],
    ["failures while the app boots", "xxxxx", 50, "wait"],
    ["one good check is not enough", "xx.", 30, "wait"],
    ["good checks that are not in a row", ".x.", 30, "wait"],
    ["two good checks in a row", "xx..", 40, "pass"],
    ["just before the limit", "xxxxxx", 59.999, "wait"],
    ["at the limit", "xxxxxx", 60, "fail"],
    ["a hanging app that never answers", "", 60, "fail"],
    ["becoming healthy exactly at the limit", "xxxx..", 60, "pass"],
  ])("%s", (_name, pattern, now, verdict) => {
    expect(
      judgeStartup({ startedAt: at(0), now: at(now), checks: checks(pattern, now) }),
    ).toBe(verdict);
  });
});

describe("judgeWatch (5 minutes, 3 failures in a row)", () => {
  it.each([
    ["no checks yet", "", 0, "wait"],
    ["healthy but too early", "....", 299, "wait"],
    ["healthy at the end", "....", 300, "pass"],
    ["one failed check", "...x", 100, "wait"],
    ["two failed checks", "..xx", 100, "wait"],
    ["three failed checks", ".xxx", 100, "fail"],
    ["three failures that are not in a row", "xx.x", 100, "wait"],
    ["recovered from two failures", ".xx.", 300, "pass"],
    ["time is up but the last check failed", "...x", 300, "wait"],
    ["time is up and the third failure arrives", ".xxx", 310, "fail"],
  ])("%s", (_name, pattern, endsAt, verdict) => {
    expect(judgeWatch({ startedAt: at(0), checks: checks(pattern, endsAt) })).toBe(verdict);
  });

  it("does not pass on old checks after the worker was down", () => {
    const beforeCrash = checks("...", 30);
    expect(judgeWatch({ startedAt: at(0), checks: beforeCrash })).toBe("wait");
    const afterRestart = [...beforeCrash, { at: at(900), ok: true }];
    expect(judgeWatch({ startedAt: at(0), checks: afterRestart })).toBe("pass");
  });
});
