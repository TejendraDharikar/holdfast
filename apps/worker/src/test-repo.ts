import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A throwaway git repo for tests. */
export function createTestRepo() {
  const path = mkdtempSync(join(tmpdir(), "holdfast-test-repo-"));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-C", path, "-c", "user.name=test", "-c", "user.email=test@example.com", ...args],
      { encoding: "utf8" },
    ).trim();
  git("init", "-q", "-b", "main");

  const write = (files: Record<string, string>) => {
    for (const [name, content] of Object.entries(files)) writeFileSync(join(path, name), content);
  };
  return {
    path,
    git,
    write,
    commit(files: Record<string, string>): string {
      write(files);
      git("add", "-A");
      git("-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "--no-verify", "-m", "test");
      return git("rev-parse", "HEAD");
    },
    remove: () => rmSync(path, { recursive: true, force: true }),
  };
}
