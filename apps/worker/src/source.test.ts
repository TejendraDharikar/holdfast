import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveCommit, withCommitFiles } from "./source.ts";
import { createTestRepo } from "./test-repo.ts";

let repo: ReturnType<typeof createTestRepo>;
beforeEach(() => {
  repo = createTestRepo();
});
afterEach(() => repo.remove());

describe("source", () => {
  it("gives exactly the committed files, then deletes them", async () => {
    const first = repo.commit({ "app.js": "v1" });
    repo.commit({ "app.js": "v2" });
    repo.write({ "app.js": "not committed", ".env": "SECRET=1" });

    const directory = await withCommitFiles(
      { repoPath: repo.path, commitSha: first },
      async (dir) => {
        expect(await readdir(dir)).toEqual(["app.js"]);
        expect(await readFile(join(dir, "app.js"), "utf8")).toBe("v1");
        return dir;
      },
    );
    expect(existsSync(join(directory, ".."))).toBe(false);
  });

  it("deletes the files when the work fails", async () => {
    const commitSha = repo.commit({ "app.js": "v1" });
    let directory = "";
    const work = withCommitFiles({ repoPath: repo.path, commitSha }, async (dir) => {
      directory = dir;
      throw new Error("build failed");
    });
    await expect(work).rejects.toThrow("build failed");
    expect(existsSync(join(directory, ".."))).toBe(false);
  });

  it("resolves a branch to a full SHA and refuses anything that is not a commit", async () => {
    const sha = repo.commit({ "app.js": "v1" });
    expect(await resolveCommit(repo.path, "main")).toBe(sha);
    await expect(resolveCommit(repo.path, "nope")).rejects.toThrow();
    await expect(resolveCommit(repo.path, "--all")).rejects.toThrow();
  });
});
