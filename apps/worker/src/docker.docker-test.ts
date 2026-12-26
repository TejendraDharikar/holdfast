import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { App, Deployment } from "@holdfast/core";
import Docker from "dockerode";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildImage } from "./build-image.ts";
import { Containers, type RunningContainer } from "./containers.ts";
import { release } from "./release.ts";
import { createTestRepo } from "./test-repo.ts";

const SERVER = `
  console.log("token is " + process.env.TOKEN);
  require("http").createServer((req, res) => {
    if (req.url === "/crash") process.exit(7);
    res.end(process.env.GREETING + " v1");
  }).listen(process.env.PORT);
`;
const DOCKERFILE = `FROM node:22-alpine
COPY server.js /server.js
CMD ["node", "/server.js"]
`;

const docker = new Docker();
const containers = new Containers(docker);
const repo = createTestRepo();
const images: string[] = [];
const started: string[] = [];
const app = App.create({
  id: "holdfast-test",
  name: "holdfast-test",
  repo: "local/holdfast-test",
  branch: "main",
  dockerfilePath: "Dockerfile",
  containerPort: 8080,
  healthPath: "/",
});

async function deploy(commitSha: string) {
  const env = { TOKEN: "super-secret-token", GREETING: "hello" };
  const logs: string[] = [];
  const deployment = Deployment.queue({
    id: randomUUID(),
    appId: app.id,
    commitSha,
    at: new Date(),
  });
  const result = await release(
    { deployment, env, onLog: (line) => logs.push(line) },
    {
      build: (onLog) => buildImage({ app, deployment, repoPath: repo.path, onLog }),
      start: (image, onLog) => containers.start({ app, deployment, image, env, onLog }),
    },
  );
  if (result.image) images.push(result.image);
  if (result.ok) started.push(result.container.id);
  return { deployment, result, logs };
}

/** Retries while the app boots. Real health checks arrive in Phase 3. */
async function get(container: RunningContainer): Promise<string> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    try {
      return await (await fetch(container.url)).text();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await setTimeout(100);
    }
  }
}

// Concurrent because nearly all the time is spent waiting for Docker.
describe.concurrent("with real Docker", () => {
  let good: string;
  beforeAll(() => {
    good = repo.commit({ "server.js": SERVER, Dockerfile: DOCKERFILE });
    repo.write({ "server.js": "this is not committed and would crash" });
  });
  afterAll(async () => {
    await Promise.all(started.map((id) => containers.remove(id).catch(() => {})));
    await Promise.all(images.map((image) => containers.removeImage(image).catch(() => {})));
    repo.remove();
  });

  it("builds a commit and runs two versions beside each other", async () => {
    const [first, second] = await Promise.all([deploy(good), deploy(good)]);
    if (!first.result.ok || !second.result.ok) throw new Error("expected both to start");

    expect(first.result.container.url).not.toBe(second.result.container.url);
    expect(await get(first.result.container)).toBe("hello v1");
    expect(await get(second.result.container)).toBe("hello v1");

    const info = await docker.getContainer(first.result.container.id).inspect();
    expect(info.NetworkSettings.Ports["8080/tcp"]?.map((p) => p.HostIp)).toEqual(["127.0.0.1"]);
    expect(info.HostConfig.Memory).toBe(512 * 1024 * 1024);
  });

  it("follows the logs of a crashing app to the end and reports its exit code", async () => {
    const { result } = await deploy(good);
    if (!result.ok) throw new Error(result.reason);
    const lines: string[] = [];
    const following = containers.followLogs(result.container.id, (line) => lines.push(line));
    await get(result.container);
    await fetch(`${result.container.url}/crash`).catch(() => {});

    expect(await containers.waitForExit(result.container.id)).toBe(7);
    await following;
    expect(lines).toEqual(["token is super-secret-token"]);
    await expect(containers.remove(result.container.id)).resolves.toBeUndefined();
  });

  it("ends as build_failed when the Dockerfile is broken", async () => {
    const broken = repo.commit({ Dockerfile: "FROM node:22-alpine\nRUN echo oh-no && exit 4\n" });
    const { deployment, result, logs } = await deploy(broken);
    expect(result.ok).toBe(false);
    expect(deployment.state).toBe("build_failed");
    expect(logs.join("\n")).toContain("oh-no");
  });

  it("ends as release_failed, leaving no container, when it cannot start", async () => {
    const broken = repo.commit({ Dockerfile: 'FROM node:22-alpine\nUSER nobody-here\n' });
    const { deployment, result } = await deploy(broken);
    expect(result.ok).toBe(false);
    expect(deployment.state).toBe("release_failed");
    const left = await docker.listContainers({
      all: true,
      filters: { label: [`holdfast.deployment=${deployment.id}`] },
    });
    expect(left).toEqual([]);
  });

  // Docker's init process starts fine and only then finds nothing to run. Whether `start` sees
  // the exit or it comes just after is down to timing, but the evidence must survive both ways.
  it("keeps the exit code and logs when the app dies at once", async () => {
    const broken = repo.commit({ Dockerfile: 'FROM node:22-alpine\nENTRYPOINT ["/missing"]\n' });
    const { result, logs } = await deploy(broken);
    let ending = result.ok ? "" : result.reason;
    if (result.ok) {
      ending = `code ${await containers.waitForExit(result.container.id)}`;
      await containers.followLogs(result.container.id, (line) => logs.push(line));
    }
    expect(ending).toContain("code 127");
    expect(logs.join("\n")).toContain("exec /missing failed");
  });
});
