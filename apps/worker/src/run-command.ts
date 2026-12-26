import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export interface RunOptions {
  onLine?: (line: string) => void;
  signal?: AbortSignal | undefined;
  timeoutMs?: number;
  /** Added to this process's own variables. Unlike arguments, `ps` doesn't show them. */
  env?: Readonly<Record<string, string>>;
}

/**
 * Runs a program and reports its output line by line. Arguments are passed as a list and no
 * shell is involved, so a value like "; rm -rf /" is only ever text.
 */
export async function runCommand(
  command: string,
  args: readonly string[],
  { onLine, signal, timeoutMs = 60_000, env }: RunOptions = {},
): Promise<void> {
  const name = `${command} ${args[0] ?? ""}`.trim();
  const timeout = AbortSignal.timeout(timeoutMs);
  const child = spawn(command, args, {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...env },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });

  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream, crlfDelay: Infinity }).on("line", (line) => onLine?.(line));
  }

  await new Promise<void>((resolve, reject) => {
    child.once("error", (error) => {
      if (timeout.aborted && !signal?.aborted) {
        reject(new Error(`"${name}" took longer than ${timeoutMs / 1000} seconds`));
      } else if (signal?.aborted) {
        reject(new Error(`"${name}" was cancelled`));
      } else {
        reject(new Error(`"${name}" could not run: ${error.message}`));
      }
    });
    child.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`"${name}" failed with exit code ${code}`));
    });
  });
}
