import { describe, expect, it } from "vitest";
import { runCommand } from "./run-command.ts";

const node = (code: string) => ["-e", code] as const;

describe("runCommand", () => {
  it("reports stdout and stderr by line, including a last line with no newline", async () => {
    const lines: string[] = [];
    await runCommand("node", node('console.log("a\\nb"); process.stderr.write("c")'), {
      onLine: (line) => lines.push(line),
    });
    expect(lines.toSorted()).toEqual(["a", "b", "c"]);
  });

  it("does not let a shell interpret arguments", async () => {
    const lines: string[] = [];
    await runCommand("echo", ["$(whoami); ls"], { onLine: (line) => lines.push(line) });
    expect(lines).toEqual(["$(whoami); ls"]);
  });

  it("fails with the exit code", async () => {
    await expect(runCommand("node", node("process.exit(3)"))).rejects.toThrow("exit code 3");
  });

  it("fails when the program does not exist", async () => {
    await expect(runCommand("holdfast-missing", [])).rejects.toThrow("could not run");
  });

  it("stops a command that takes too long", async () => {
    await expect(runCommand("sleep", ["30"], { timeoutMs: 100 })).rejects.toThrow("took longer");
  });

  it("can be cancelled", async () => {
    const stop = new AbortController();
    const running = runCommand("sleep", ["30"], { signal: stop.signal });
    stop.abort();
    await expect(running).rejects.toThrow("cancelled");
  });
});
