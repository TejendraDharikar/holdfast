import { randomUUID } from "node:crypto";
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import { App, Deployment, DomainError } from "@holdfast/core";
import { Store, takeWorkerLock } from "@holdfast/db";
import { buildImage } from "./build-image.ts";
import { createReleaser, publicUrl } from "./create-releaser.ts";
import { messageOf } from "./releaser.ts";
import { resolveCommit } from "./source.ts";

const USAGE = `Usage: pnpm deploy:local <repo folder> [options]

  --ref <ref>            commit, branch or tag to deploy (default: HEAD)
  --name <name>          app name, also its address (default: the folder name)
  --port <port>          port the app listens on in its container (default: 3000)
  --dockerfile <path>    path inside the repo (default: Dockerfile)
  --health-path <path>   page that shows the app is healthy (default: /)
  --env-file <path>      environment variables for the running app
  --watch-seconds <n>    how long to watch after the switch (default: 300)`;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      ref: { type: "string", default: "HEAD" },
      name: { type: "string" },
      port: { type: "string", default: "3000" },
      dockerfile: { type: "string", default: "Dockerfile" },
      "health-path": { type: "string", default: "/" },
      "env-file": { type: "string" },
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

  // pnpm runs scripts from the workspace root. INIT_CWD is where the user typed the command.
  const fromUser = (path: string) => resolve(process.env["INIT_CWD"] ?? process.cwd(), path);
  const repoPath = fromUser(positionals[0]!);
  const name = values.name ?? basename(repoPath);
  const envFile = values["env-file"];
  const app = App.create({
    id: name,
    name,
    repo: `local/${name}`,
    branch: "main",
    dockerfilePath: values.dockerfile,
    containerPort: Number(values.port),
    healthPath: values["health-path"],
    ...(envFile === undefined ? {} : { envFile: fromUser(envFile) }),
  });
  const commitSha = await resolveCommit(repoPath, values.ref);

  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => stop.abort());
  const { signal } = stop;

  const releaseLock = await takeWorkerLock(databaseUrl);
  const store = new Store(databaseUrl);
  try {
    const releaser = createReleaser({
      store,
      say: (about, message) => console.log(`[holdfast] ${about.name}: ${message}`),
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
      onLog: (line) => console.log(line),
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
