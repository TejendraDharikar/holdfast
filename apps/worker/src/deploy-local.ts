import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { parseArgs, parseEnv } from "node:util";
import { App, Deployment } from "@holdfast/core";
import { buildImage } from "./build-image.ts";
import { Containers } from "./containers.ts";
import { createRedactor } from "./redact.ts";
import { release } from "./release.ts";
import { resolveCommit } from "./source.ts";

const USAGE = `Usage: pnpm deploy:local <repo folder> [options]

  --ref <ref>          commit, branch or tag to deploy (default: HEAD)
  --name <name>        app name (default: the folder name)
  --port <port>        port the app listens on in its container (default: 3000)
  --dockerfile <path>  path inside the repo (default: Dockerfile)
  --env-file <path>    environment variables for the running app`;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      ref: { type: "string", default: "HEAD" },
      name: { type: "string" },
      port: { type: "string", default: "3000" },
      dockerfile: { type: "string", default: "Dockerfile" },
      "env-file": { type: "string" },
    },
  });
  if (positionals.length !== 1) {
    console.error(USAGE);
    return 2;
  }

  // pnpm runs scripts from the workspace root. INIT_CWD is where the user typed the command.
  const fromUser = (path: string) => resolve(process.env["INIT_CWD"] ?? process.cwd(), path);
  const repoPath = fromUser(positionals[0]!);
  const name = values.name ?? basename(repoPath);
  const app = App.create({
    id: name,
    name,
    repo: `local/${name}`,
    branch: "main",
    dockerfilePath: values.dockerfile,
    containerPort: Number(values.port),
    healthPath: "/",
  });
  const envFile = values["env-file"];
  const env = envFile
    ? (parseEnv(await readFile(fromUser(envFile), "utf8")) as Record<string, string>)
    : {};
  const deployment = Deployment.queue({
    id: randomUUID(),
    appId: app.id,
    commitSha: await resolveCommit(repoPath, values.ref),
    at: new Date(),
  });

  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => stop.abort());

  const containers = new Containers();
  const say = (message: string) => console.log(`[holdfast] ${message}`);
  say(`building ${name} at ${deployment.commitSha.slice(0, 7)}`);

  const result = await release(
    { deployment, env, onLog: (line) => console.log(line) },
    {
      build: (onLog) => buildImage({ app, deployment, repoPath, onLog, signal: stop.signal }),
      start: (image, onLog) => containers.start({ app, deployment, image, env, onLog }),
    },
  );

  try {
    if (!result.ok) {
      say(`${deployment.state}: ${result.reason}`);
      return 1;
    }
    const { container } = result;
    try {
      say(`running at ${container.url} (Ctrl+C to stop and clean up)`);
      const redact = createRedactor(env);
      const logs = containers.followLogs(container.id, (line) => console.log(redact(line)));
      const stopped = new Promise<"stopped">((done) => {
        if (stop.signal.aborted) done("stopped");
        stop.signal.addEventListener("abort", () => done("stopped"));
      });
      const outcome = await Promise.race([containers.waitForExit(container.id), stopped]);
      if (outcome === "stopped") return 0;
      await logs;
      say(`the app exited by itself with code ${outcome}`);
      return 1;
    } finally {
      say("cleaning up");
      await containers.remove(container.id);
    }
  } finally {
    if (result.image) await containers.removeImage(result.image);
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(`[holdfast] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
