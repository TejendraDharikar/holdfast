import type { LogLine } from "@holdfast/db";
import { describe, expect, it } from "vitest";
import { LogWriter, MAX_OUTPUT_LINES } from "./log-writer.ts";

function setup(alreadyStored = 0) {
  const saves: LogLine[][] = [];
  const problems: string[] = [];
  const world = { saves, problems, broken: false };
  const writer = new LogWriter(
    {
      lastLogPosition: async () => alreadyStored - 1,
      addLogLines: async (_id, lines) => {
        if (world.broken) throw new Error("database is down");
        saves.push([...lines]);
      },
    },
    (message) => problems.push(message),
  );
  return Object.assign(world, { writer });
}

describe("LogWriter", () => {
  it("saves many lines at once, numbered in order", async () => {
    const { writer, saves } = setup();
    writer.add("d", "step", "building");
    writer.add("d", "output", "one");
    await writer.flush();
    writer.add("d", "output", "two");
    await writer.flush();
    expect(saves.map((lines) => lines.map((l) => [l.position, l.kind, l.text]))).toEqual([
      [
        [0, "step", "building"],
        [1, "output", "one"],
      ],
      [[2, "output", "two"]],
    ]);
  });

  it("saves by itself after a moment", async () => {
    const { writer, saves } = setup();
    writer.add("d", "output", "hello");
    await expect.poll(() => saves.length).toBe(1);
  });

  it("continues after the lines of an earlier worker", async () => {
    const { writer, saves } = setup(7);
    writer.add("d", "step", "continuing");
    await writer.flush();
    expect(saves[0]?.[0]?.position).toBe(7);
  });

  it("removes terminal colours and shortens very long lines", async () => {
    const { writer, saves } = setup();
    writer.add("d", "output", "\u001b[32mgreen\u001b[0m");
    writer.add("d", "output", "x".repeat(3000));
    await writer.flush();
    expect(saves[0]?.[0]?.text).toBe("green");
    expect(saves[0]?.[1]?.text).toHaveLength(2001);
  });

  it("cuts endless output but still records Holdfast's own steps", async () => {
    const { writer, saves } = setup();
    for (let i = 0; i < MAX_OUTPUT_LINES + 50; i++) writer.add("d", "output", "again");
    writer.add("d", "step", "is live");
    await writer.flush();
    expect(saves[0]).toHaveLength(MAX_OUTPUT_LINES + 2);
    expect(saves[0]?.slice(-2).map((line) => line.text)).toEqual([
      "more than 5000 lines, so the rest is not saved",
      "is live",
    ]);
  });

  it("reports a database problem without throwing, and carries on", async () => {
    const world = setup();
    world.broken = true;
    world.writer.add("d", "output", "lost");
    await world.writer.flush();
    expect(world.problems).toEqual(["could not save 1 log lines: database is down"]);
    world.broken = false;
    world.writer.add("d", "output", "saved");
    await world.writer.flush();
    expect(world.saves[0]?.[0]?.text).toBe("saved");
  });
});
