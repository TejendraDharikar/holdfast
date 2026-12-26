import { describe, expect, it } from "vitest";
import { chooseRelease } from "./choose-release.ts";
import { Deployment } from "./deployment.ts";

const waiting = (...commits: string[]) =>
  commits.map((letter, index) =>
    Deployment.queue({
      id: String(index),
      appId: "app",
      commitSha: letter.repeat(40),
      at: new Date(index),
    }),
  );
const ids = (deployments: readonly Deployment[]) => deployments.map(({ id }) => id);

describe("chooseRelease", () => {
  it.each([
    ["one waiting", ["a"], "a", "0", []],
    ["several pushes in a row", ["a", "b", "c"], "c", "2", ["0", "1"]],
    ["pushes that arrived out of order", ["b", "a"], "b", "0", ["1"]],
    ["the same commit twice", ["a", "a"], "a", "1", ["0"]],
    ["a newer commit whose push hasn't arrived", ["a", "b"], "c", undefined, ["0", "1"]],
    ["nothing waiting", [], "a", undefined, []],
  ])("%s", (_name, commits, current, release, outdated) => {
    const result = chooseRelease(waiting(...commits), current.repeat(40));
    expect(result.release?.id).toBe(release);
    expect(ids(result.outdated)).toEqual(outdated);
  });
});
