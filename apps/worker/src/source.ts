import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { runCommand } from "./run-command.ts";

/** Turns a branch, tag or short SHA into the full SHA it points to right now. */
export async function resolveCommit(repoPath: string, ref: string): Promise<string> {
  const { stdout } = await promisify(execFile)("git", [
    "-C",
    repoPath,
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${ref}^{commit}`,
  ]);
  return stdout.trim();
}

/**
 * Gives `use` a temporary folder holding exactly the files in one commit, then deletes it.
 *
 * Building in the repo folder itself would pick up uncommitted edits and local .env files,
 * and the image would no longer match the commit it is labelled with.
 */
export async function withCommitFiles<T>(
  input: { repoPath: string; commitSha: string; signal?: AbortSignal | undefined },
  use: (directory: string) => Promise<T>,
): Promise<T> {
  const workspace = await mkdtemp(join(tmpdir(), "holdfast-"));
  try {
    const archive = join(workspace, "source.tar");
    const directory = join(workspace, "source");
    const { repoPath, commitSha, signal } = input;
    await mkdir(directory);
    await runCommand(
      "git",
      ["-C", repoPath, "archive", "--format=tar", `--output=${archive}`, commitSha],
      { signal },
    );
    await runCommand("tar", ["-xf", archive, "-C", directory], { signal });
    return await use(directory);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}
