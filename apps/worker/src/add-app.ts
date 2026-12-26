import { access, constants } from "node:fs/promises";
import { parseArgs } from "node:util";
import { Store } from "@holdfast/db";
import { APP_OPTIONS, APP_USAGE, appFromOptions } from "./app-options.ts";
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

  const store = new Store(databaseUrl);
  try {
    await store.saveApp(app);
  } finally {
    await store.close();
  }
  console.log(`[holdfast] ${app.name}: pushes to ${app.repo} (${app.branch}) will be deployed`);
} catch (error) {
  console.error(`[holdfast] ${messageOf(error)}`);
  process.exitCode = 1;
}
