import { App, Deployment } from "@holdfast/core";
import { describe, expect, it } from "vitest";
import { AppQueue, type AppQueueParts } from "./app-queue.ts";

const sha = (letter: string) => letter.repeat(40);
const app = (id: string) =>
  App.create({
    id,
    name: id,
    repo: `octo/${id}`,
    branch: "main",
    dockerfilePath: "Dockerfile",
    containerPort: 3000,
    healthPath: "/",
  });

/** `log` shows what was fetched, built and released, in order. Releases always succeed. */
function createWorld(appIds = ["shop"]) {
  const log: string[] = [];
  const deployments: Deployment[] = [];
  const stop = new AbortController();
  const world = {
    log,
    deployments,
    stop,
    branch: "a",
    fetchFails: false,
    recoverFails: false,
    minutes: 0,
    duringBuild: async (_appId: string) => {},
  };
  const now = () => new Date(world.minutes * 60_000);
  const parts: AppQueueParts = {
    store: {
      findApp: async (id) => (appIds.includes(id) ? app(id) : undefined),
      findLive: async (id) => deployments.find((d) => d.appId === id && d.state === "live"),
      listQueued: async (id) => deployments.filter((d) => d.appId === id && d.state === "queued"),
      addQueued: async (d) => deployments.push(d) > 0,
      saveDeployment: async () => {},
      saveFailure: async () => {},
    },
    releaser: {
      recoverApp: async ({ id }) => {
        if (world.recoverFails) throw new Error("Docker is down");
        log.push(`recover ${id}`);
      },
      release: async ({ app: { id }, deployment: d, buildImage }) => {
        d.startBuild(now());
        await buildImage(() => {});
        d.startContainer(now());
        d.startChecks(now());
        d.startWatch(now());
        const live = deployments.find((other) => other.appId === id && other.state === "live");
        live?.supersede(now());
        d.confirmLive(now());
        log.push(`${id} live ${d.commitSha[0]}`);
      },
    },
    fetchBranch: async () => {
      if (world.fetchFails) throw new Error("repo not found");
      return { repoPath: "/repo", commitSha: sha(world.branch) };
    },
    buildImage: async ({ app: { id }, deployment }) => {
      log.push(`build ${id} ${deployment.commitSha[0]}`);
      await world.duringBuild(id);
      log.push(`built ${id} ${deployment.commitSha[0]}`);
      return "image";
    },
    now,
    say: (_id, message) => void (message.startsWith("will try") && log.push(message)),
    onOutput: () => {},
    signal: stop.signal,
  };
  const queue = new AppQueue(parts);
  return Object.assign(world, {
    queue,
    push(letter: string, appId = "shop") {
      const d = Deployment.queue({
        id: `${appId}-${deployments.length}`,
        appId,
        commitSha: sha(letter),
        at: now(),
      });
      deployments.push(d);
      return d;
    },
    states: () => deployments.map((d) => `${d.commitSha[0]} ${d.state}`),
  });
}

describe("AppQueue", () => {
  it("finishes old work first, then releases what is waiting", async () => {
    const world = createWorld();
    world.push("a");
    world.queue.wake("shop");
    await world.queue.idle();
    expect(world.log).toEqual(["recover shop", "build shop a", "built shop a", "shop live a"]);
  });

  it("skips to the newest commit when several are waiting", async () => {
    const world = createWorld();
    for (const letter of ["a", "b", "c"]) world.push(letter);
    world.branch = "c";
    world.queue.wake("shop");
    await world.queue.idle();
    expect(world.states()).toEqual(["a superseded", "b superseded", "c live"]);
  });

  it("releases the branch's commit even if its own push never arrived", async () => {
    const world = createWorld();
    world.push("a");
    world.branch = "b";
    world.queue.wake("shop");
    await world.queue.idle();
    expect(world.states()).toEqual(["a superseded", "b live"]);
  });

  it("does nothing for a late push when the newest commit is already live", async () => {
    const world = createWorld();
    world.push("b");
    world.branch = "b";
    world.queue.wake("shop");
    await world.queue.idle();
    world.push("a"); // delivered after b, but older
    world.queue.wake("shop");
    await world.queue.idle();
    expect(world.states()).toEqual(["b live", "a superseded"]);
    expect(world.log.filter((line) => line.startsWith("build "))).toHaveLength(1);
  });

  it("releases a push that arrives during a release afterwards, never at the same time", async () => {
    const world = createWorld();
    world.push("a");
    world.duringBuild = async () => {
      world.duringBuild = async () => {};
      world.push("b");
      world.branch = "b";
      world.queue.wake("shop");
    };
    world.queue.wake("shop");
    await world.queue.idle();
    expect(world.log.filter((line) => !line.startsWith("recover"))).toEqual([
      "build shop a",
      "built shop a",
      "shop live a",
      "build shop b",
      "built shop b",
      "shop live b",
    ]);
  });

  it("builds one image at a time across apps, even after a build fails", async () => {
    const world = createWorld(["blog", "shop"]);
    world.push("a", "blog");
    world.push("a", "shop");
    world.duringBuild = async (id) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (id === "blog") throw new Error("build failed");
    };
    world.queue.wake("blog");
    world.queue.wake("shop");
    await world.queue.idle();
    const builds = world.log.filter((line) => line.startsWith("buil"));
    expect(builds).toEqual(["build blog a", "build shop a", "built shop a"]);
  });

  it("keeps a push waiting while GitHub can't be reached, and gives up after 10 minutes", async () => {
    const world = createWorld();
    const deployment = world.push("a");
    world.fetchFails = true;
    world.minutes = 9;
    world.queue.wake("shop");
    await world.queue.idle();
    expect(deployment.state).toBe("queued");
    expect(world.log).toContain("will try again: repo not found");

    world.minutes = 10;
    world.queue.wake("shop");
    await world.queue.idle();
    expect(deployment.state).toBe("build_failed");
    expect(deployment.failureReason).toBe("repo not found");
  });

  it("starts nothing new while an unfinished release can't be recovered", async () => {
    const world = createWorld();
    const deployment = world.push("a");
    world.recoverFails = true;
    world.queue.wake("shop");
    await world.queue.idle();
    expect(deployment.state).toBe("queued");

    world.recoverFails = false;
    world.queue.wake("shop");
    await world.queue.idle();
    expect(deployment.state).toBe("live");
  });

  it("ignores unknown apps, and everything after it was told to stop", async () => {
    const world = createWorld();
    world.queue.wake("unknown");
    await world.queue.idle();
    world.push("a");
    world.stop.abort();
    world.queue.wake("shop");
    await world.queue.idle();
    expect(world.log).toEqual([]);
  });
});
