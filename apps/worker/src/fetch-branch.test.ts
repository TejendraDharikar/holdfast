import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { App } from "@holdfast/core";
import { afterEach, beforeEach, expect, it } from "vitest";
import { fetchBranch } from "./fetch-branch.ts";
import { createTestRepo } from "./test-repo.ts";

let remote: ReturnType<typeof createTestRepo>;
let dataDirectory: string;
beforeEach(() => {
  remote = createTestRepo();
  dataDirectory = mkdtempSync(join(tmpdir(), "holdfast-test-data-"));
});
afterEach(() => {
  remote.remove();
  rmSync(dataDirectory, { recursive: true });
});

const fetch = (branch = "main") =>
  fetchBranch(
    App.create({
      id: "shop",
      name: "shop",
      repo: "octo/shop",
      branch,
      dockerfilePath: "Dockerfile",
      containerPort: 3000,
      healthPath: "/",
    }),
    { dataDirectory, githubToken: "secret-token", remoteUrl: `file://${remote.path}` },
  );

it("follows the branch, also after its history was rewritten", async () => {
  const first = remote.commit({ "a.txt": "1" });
  expect((await fetch()).commitSha).toBe(first);
  const second = remote.commit({ "a.txt": "2" });
  expect((await fetch()).commitSha).toBe(second);
  remote.git("reset", "-q", "--hard", first);
  const rewritten = remote.commit({ "a.txt": "3" });
  expect((await fetch()).commitSha).toBe(rewritten);
});

it("explains what went wrong, without the token", async () => {
  remote.commit({ "a.txt": "1" });
  const error = await fetch("missing").catch((reason: Error) => reason);
  expect(String(error)).toMatch(/Could not fetch octo\/shop \(missing\): .*missing/);
  expect(String(error)).not.toContain("secret-token");
});
