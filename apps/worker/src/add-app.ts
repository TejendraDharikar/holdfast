import { randomUUID } from "node:crypto";
import { access, constants } from "node:fs/promises";
import { parseArgs } from "node:util";
import { Deployment } from "@holdfast/core";
import { Store } from "@holdfast/db";
import { APP_OPTIONS, APP_USAGE, appFromOptions } from "./app-options.ts";
import { DATA_DIRECTORY, fetchBranch } from "./fetch-branch.ts";
import { messageOf } from "./releaser.ts";

const USAGE = `Usage: pnpm app:add <owner/repo> [options]

Adds a GitHub repo, or changes the settings of one that was added before.

  --branch <branch>      pushes to this branch are deployed (default: main)
${APP_USAGE}`;

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { ...APP_OPTIONS, branch: { type: "string", default: "main" } },
  });
  const [repo] = positionals;
  if (!repo || positionals.length > 1) {
    console.error(USAGE);
    process.exit(2);
  }
  const databaseUrl = process.env["DATABASE_URL"];
  if (!databaseUrl) throw new Error("DATABASE_URL is not set. Copy .env.example to .env");

  const name = values.name ?? repo.split("/").at(-1)!.toLowerCase();
  const app = appFromOptions(values, { name, repo, branch: values.branch });
  if (app.envFile) await access(app.envFile, constants.R_OK);

  // Also shows right away whether the repo and branch exist and can be read.
  const { commitSha } = await fetchBranch(app, {
    dataDirectory: DATA_DIRECTORY,
    githubToken: process.env["GITHUB_TOKEN"] || undefined,
  });

  const store = new Store(databaseUrl);
  try {
    await store.saveApp(app);
    if ((await store.listDeployments(app.id, 1)).length === 0) {
      const id = randomUUID();
      await store.addQueued(Deployment.queue({ id, appId: app.id, commitSha, at: new Date() }));
      console.log("[holdfast] the first deployment starts within a minute if the worker is running");
    }
  } finally {
    await store.close();
  }
  console.log(`[holdfast] ${app.name}: pushes to ${app.repo} (${app.branch}) will be deployed`);
} catch (error) {
  console.error(`[holdfast] ${messageOf(error)}`);
  process.exitCode = 1;
}
