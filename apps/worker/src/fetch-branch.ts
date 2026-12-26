import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { App } from "@holdfast/core";
import { runCommand } from "./run-command.ts";
import { resolveCommit } from "./source.ts";

/** Downloaded repos are kept here between releases. */
export const DATA_DIRECTORY =
  process.env["HOLDFAST_DATA"] ?? fileURLToPath(new URL("../../../.data", import.meta.url));

export interface FetchedBranch {
  repoPath: string;
  /** The commit the branch is on right now. */
  commitSha: string;
}

/** Downloads the newest commit of an app's branch into a folder that is kept between releases. */
export async function fetchBranch(
  app: App,
  options: {
    dataDirectory: string;
    /** Only needed for private repos. */
    githubToken?: string | undefined;
    signal?: AbortSignal | undefined;
    /** Tests use a local folder instead of GitHub. */
    remoteUrl?: string;
  },
): Promise<FetchedBranch> {
  const { dataDirectory, githubToken, signal } = options;
  const remoteUrl = options.remoteUrl ?? `https://github.com/${app.repo}.git`;
  const repoPath = join(dataDirectory, "repos", `${app.name}.git`);
  const output: string[] = [];
  const git = (...args: string[]) =>
    runCommand("git", ["-C", repoPath, ...args], {
      signal,
      timeoutMs: 120_000,
      onLine: (line) => output.push(line),
      env: {
        // Without a terminal to answer, git would wait for a password until the time limit.
        GIT_TERMINAL_PROMPT: "0",
        GIT_ASKPASS: "",
        SSH_ASKPASS: "",
        ...(githubToken ? authentication(githubToken) : {}),
      },
    });

  await mkdir(repoPath, { recursive: true });
  try {
    await git("init", "--bare", "--quiet");
    await git(
      "fetch",
      "--depth=1", // only the newest commit is ever built
      "--no-tags",
      "--quiet",
      remoteUrl,
      `+refs/heads/${app.branch}:refs/holdfast/current`,
    );
  } catch (error) {
    const detail = output.at(-1);
    throw new Error(`Could not fetch ${app.repo} (${app.branch})${detail ? `: ${detail}` : ""}`, {
      cause: error,
    });
  }
  return { repoPath, commitSha: await resolveCommit(repoPath, "refs/holdfast/current") };
}

/** Passed as environment variables, so the token isn't visible in the process list or on disk. */
function authentication(token: string): Record<string, string> {
  const credentials = Buffer.from(`x-access-token:${token}`).toString("base64");
  return {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${credentials}`,
  };
}
