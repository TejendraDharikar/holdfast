import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { App, Deployment } from "@holdfast/core";
import { Store, takeWorkerLock } from "@holdfast/db";
import { createTestDatabase } from "@holdfast/db/testing";
import Docker from "dockerode";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildImage } from "./build-image.ts";
import { Containers } from "./containers.ts";
import { createReleaser } from "./create-releaser.ts";
import { Router } from "./router.ts";
import { createTestRepo } from "./test-repo.ts";

const docker = new Docker();
const containers = new Containers(docker);
const router = new Router({ adminUrl: "http://127.0.0.1:2019", domain: "localhost" });
const repo = createTestRepo();
const envFile = join(tmpdir(), `holdfast-test-${randomUUID()}.env`);
const apps: App[] = [];
const policy = { startupTimeoutMs: 5000, watchDurationMs: 4000 };

const DOCKERFILE = 'FROM node:22-alpine\nCOPY server.js /\nCMD ["node", "/server.js"]\n';
const server = (version: string, healthy = true) => `
  let healthy = ${healthy};
  console.log("${version} started with " + process.env.TOKEN);
  require("http").createServer((request, response) => {
    if (request.url === "/break") { healthy = false; console.log("${version} broke"); }
    response.statusCode = healthy ? 200 : 500;
    response.end("${version}");
  }).listen(process.env.PORT);
`;
const commit = (version: string, healthy?: boolean) =>
  repo.commit({ Dockerfile: DOCKERFILE, "server.js": server(version, healthy) });

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let store: Store;

beforeAll(async () => {
  writeFileSync(envFile, "TOKEN=super-secret-token\n");
  database = await createTestDatabase();
  store = new Store(database.url);
});
afterAll(async () => {
  // Settled, so that one failure doesn't leave everything else behind.
  const cleanups = await Promise.allSettled(
    apps.map(async (app) => {
      for (const id of await containers.listDeploymentIds(app)) {
        await containers.remove(app, id);
        await containers.removeImage(app, id);
      }
      await router.remove(app);
    }),
  );
  await store.close();
  await database.drop();
  repo.remove();
  rmSync(envFile);
  expect(cleanups.filter((cleanup) => cleanup.status === "rejected")).toEqual([]);
});

async function newApp(appStore = store): Promise<App> {
  const name = `hf-test-${randomBytes(4).toString("hex")}`;
  const app = App.create({
    id: name,
    name,
    repo: `local/${name}`,
    branch: "main",
    dockerfilePath: "Dockerfile",
    containerPort: 8080,
    healthPath: "/",
    envFile,
  });
  apps.push(app);
  await appStore.saveApp(app);
  return app;
}

/** Releases a commit. `onTraffic` runs once the new version starts getting traffic. */
async function release(app: App, commitSha: string, onTraffic?: () => Promise<unknown>) {
  const deployment = Deployment.queue({
    id: randomUUID(),
    appId: app.id,
    commitSha,
    at: new Date(),
  });
  let reaction: Promise<unknown> | undefined;
  const releaser = createReleaser({
    store,
    policy,
    watchIntervalMs: 300,
    say: (_app, message) => {
      if (message.startsWith("now gets the traffic")) {
        reaction = onTraffic?.();
        reaction?.catch(() => {}); // reported below, once the release is done
      }
    },
  });
  await releaser.release({
    app,
    deployment,
    buildImage: (onLog) => buildImage({ app, deployment, repoPath: repo.path, onLog }),
    onLog: () => {},
  });
  await reaction;
  return deployment;
}

/**
 * What someone opening the app's address gets: "200 v1". Tries again when the connection is cut,
 * as a browser does, because Caddy closes connections while any app's route changes.
 */
async function visit(app: App, path = "/"): Promise<string> {
  for (let tries = 1; ; tries++) {
    try {
      return await visitOnce(app, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ECONNRESET" || tries === 5) throw error;
    }
  }
}

function visitOnce(app: App, path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const headers = { Host: router.hostname(app) };
    get(`http://127.0.0.1:8080${path}`, { headers, agent: false }, async (response) => {
      try {
        let body = "";
        for await (const chunk of response) body += chunk;
        resolve(`${response.statusCode} ${body.trim()}`);
      } catch (error) {
        reject(error);
      }
    }).on("error", reject);
  });
}

/** Tries again until it works, for up to 10 seconds. */
async function eventually<T>(attempt: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      return await attempt();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await setTimeout(100);
    }
  }
}

// Concurrent because nearly all the time is spent waiting.
describe.concurrent("releasing with real Docker, Caddy and PostgreSQL", () => {
  it("replaces a version without visitors noticing, and survives a restart", async () => {
    const app = await newApp();
    const first = await release(app, commit("v1"));
    expect(first.state).toBe("live");
    expect(await visit(app)).toBe("200 v1");

    const seen = new Set<string>();
    let finished = false;
    const visitor = (async () => {
      while (!finished) {
        seen.add(await visit(app));
        await setTimeout(50);
      }
    })();
    const second = await release(app, commit("v2"));
    finished = true;
    await visitor;

    expect([...seen]).toEqual(["200 v1", "200 v2"]);
    expect((await store.findLive(app.id))?.id).toBe(second.id);
    expect(await containers.listDeploymentIds(app)).toEqual([second.id]);

    const container = docker.getContainer(`holdfast-${app.name}-${second.id}`);
    const { NetworkSettings, HostConfig } = await container.inspect();
    expect(NetworkSettings.Ports["8080/tcp"]?.map((p) => p.HostIp)).toEqual(["127.0.0.1"]);
    expect(HostConfig.RestartPolicy?.Name).toBe("unless-stopped");
    await container.restart({ t: 1 });
    await eventually(async () => expect(await visit(app)).toBe("200 v2"));
  });

  it("gives no traffic to a version that never becomes healthy", async () => {
    const app = await newApp();
    await release(app, commit("v1"));
    const bad = await release(app, commit("v2", false));

    expect(bad.state).toBe("release_failed");
    expect(bad.failureReason).toBe("Not healthy within 5 seconds (last check: HTTP 500)");
    expect(await visit(app)).toBe("200 v1");
  });

  it("rolls back a version that breaks after the switch, with a full incident", async () => {
    const app = await newApp();
    const good = await release(app, commit("v1"));
    const badCommit = commit("v2");
    const bad = await release(app, badCommit, async () => {
      expect(await visit(app)).toBe("200 v2");
      await visit(app, "/break");
    });

    expect(bad.state).toBe("rolled_back");
    expect(await visit(app)).toBe("200 v1");
    expect(await containers.listDeploymentIds(app)).toEqual([good.id]);

    const [incident] = await store.listIncidents(app.id);
    expect(incident?.props).toMatchObject({
      deploymentId: bad.id,
      commitSha: badCommit,
      outcome: "rolled_back",
      reason: "3 health checks failed in a row (last: HTTP 500)",
      logs: "v2 started with [redacted]\nv2 broke\n",
      restoredDeploymentId: good.id,
    });
    expect(incident?.props.timeline.map((entry) => entry.state)).toEqual([
      "queued",
      "building",
      "starting",
      "checking",
      "watching",
      "rolled_back",
    ]);
  });

  it("claims no rollback when a first release breaks", async () => {
    const app = await newApp();
    const bad = await release(app, commit("v1"), () => visit(app, "/break"));
    expect(bad.state).toBe("release_failed");
    expect(bad.restoredDeploymentId).toBeUndefined();
    expect(await visit(app)).toBe("404 Holdfast has no running app at this address.");
  });

  it("explains an app that dies at once", async () => {
    const app = await newApp();
    const bad = await release(
      app,
      repo.commit({ Dockerfile: 'FROM node:22-alpine\nENTRYPOINT ["/missing"]\n' }),
    );
    expect(bad.failureReason).toBe("The app exited with code 127");
    const [incident] = await store.listIncidents(app.id);
    expect(incident?.props.logs).toContain("exec /missing failed");
    expect(await containers.listDeploymentIds(app)).toEqual([]);
  });

  it("finishes a release after its worker is killed during the watch", async () => {
    // Its own database, because recovery covers every app in one.
    const ownDatabase = await createTestDatabase();
    const ownStore = new Store(ownDatabase.url);
    try {
      const app = await newApp(ownStore);
      const worker = spawn(
        "node",
        [
          fileURLToPath(new URL("deploy-local.ts", import.meta.url)),
          repo.path,
          `--ref=${commit("v1")}`,
          `--name=${app.name}`,
          "--port=8080",
          `--env-file=${envFile}`,
        ],
        { env: { ...process.env, DATABASE_URL: ownDatabase.url }, stdio: ["ignore", "pipe", 2] },
      );
      for await (const line of createInterface({ input: worker.stdout! })) {
        if (line.includes("now gets the traffic")) break;
      }
      await expect(takeWorkerLock(ownDatabase.url)).rejects.toThrow("already running");
      worker.kill("SIGKILL");
      // PostgreSQL notices the closed connection and lets the next worker in.
      const releaseLock = await eventually(() => takeWorkerLock(ownDatabase.url));
      await releaseLock();
      expect((await ownStore.findInProgress(app.id))?.state).toBe("watching");

      const releaser = createReleaser({
        store: ownStore,
        policy,
        watchIntervalMs: 300,
        say: () => {},
      });
      await releaser.recover();

      expect((await ownStore.findLive(app.id))?.commitSha).toBeDefined();
      expect(await visit(app)).toBe("200 v1");
    } finally {
      await ownStore.close();
      await ownDatabase.drop();
    }
  });
});
