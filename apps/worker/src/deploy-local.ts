import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { Deployment, DomainError } from "@holdfast/core";
import { Store, takeWorkerLock } from "@holdfast/db";
import { APP_OPTIONS, APP_USAGE, appFromOptions, fromUserFolder } from "./app-options.ts";
import { buildImage } from "./build-image.ts";
import { createReleaser, publicUrl } from "./create-releaser.ts";
import { LogWriter } from "./log-writer.ts";
import { messageOf } from "./releaser.ts";
import { resolveCommit } from "./source.ts";

const USAGE = `Usage: pnpm deploy:local <repo folder> [options]

  --ref <ref>            commit, branch or tag to deploy (default: HEAD)
${APP_USAGE}
  --watch-seconds <n>    how long to watch after the switch (default: 300)`;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      ref: { type: "string", default: "HEAD" },
      ...APP_OPTIONS,
      "watch-seconds": { type: "string", default: "300" },
    },
  });
  if (positionals.length !== 1) {
    console.error(USAGE);
    return 2;
  }
  const databaseUrl = process.env["DATABASE_URL"];
  if (!databaseUrl) throw new Error("DATABASE_URL is not set. Copy .env.example to .env");
  const watchSeconds = Number(values["watch-seconds"]);
  if (!(watchSeconds > 0)) throw new DomainError("--watch-seconds must be a number above 0");

  const repoPath = fromUserFolder(positionals[0]!);
  const name = values.name ?? basename(repoPath);
  const app = appFromOptions(values, { name, repo: `local/${name}`, branch: "main" });
  const commitSha = await resolveCommit(repoPath, values.ref);

  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => stop.abort());
  const { signal } = stop;

  const releaseLock = await takeWorkerLock(databaseUrl);
  const store = new Store(databaseUrl);
  const logs = new LogWriter(store, (message) => console.error(`[holdfast] ${message}`));
  try {
    const existing = await store.findApp(app.id);
    if (existing && existing.repo !== app.repo) {
      throw new Error(`${name} is deployed from ${existing.repo}. Choose another --name`);
    }
    const releaser = createReleaser({
      store,
      say: (about, message, deployment) => {
        console.log(`[holdfast] ${about.name}: ${message}`);
        if (deployment) logs.add(deployment.id, "step", message);
      },
      policy: { watchDurationMs: watchSeconds * 1000 },
    });
    await releaser.recover(signal);
    await store.saveApp(app);

    const deployment = Deployment.queue({
      id: randomUUID(),
      appId: app.id,
      commitSha,
      at: new Date(),
    });
    await releaser.release({
      app,
      deployment,
      buildImage: (onLog) => buildImage({ app, deployment, repoPath, onLog, signal }),
      onLog: (line) => {
        console.log(line);
        logs.add(deployment.id, "output", line);
      },
      signal,
    });
    if (deployment.state !== "live") return 1;
    console.log(`[holdfast] open ${publicUrl(app)}`);
    return 0;
  } catch (error) {
    if (!signal.aborted) throw error;
    console.log("[holdfast] stopped early. The next run will finish or undo this release");
    return 1;
  } finally {
    await logs.flush();
    await store.close();
    await releaseLock();
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(`[holdfast] ${messageOf(error)}`);
  process.exitCode = 1;
}
