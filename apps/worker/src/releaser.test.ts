import { App, DEFAULT_HEALTH_POLICY, Deployment, type Incident } from "@holdfast/core";
import { describe, expect, it } from "vitest";
import type { AppContainer } from "./containers.ts";
import { Releaser, type ReleaserParts } from "./releaser.ts";

const OLD = "old";
const NEW = "new";
const SECRET = "hunter2-secret";

/** "caddy reply": Caddy makes the change, but its answer gets lost. */
type Part = "build" | "start" | "caddy" | "caddy reply" | "env";

const app = App.create({
  id: "shop",
  name: "shop",
  repo: "local/shop",
  branch: "main",
  dockerfilePath: "Dockerfile",
  containerPort: 3000,
  healthPath: "/",
});

/**
 * A pretend server with a clock that jumps forward instead of waiting. `log` records the changes
 * that matter to users, in order. `at(seconds, action)` makes something happen later.
 */
function createWorld() {
  let seconds = 0;
  const events: { at: number; action: () => void }[] = [];
  const log: string[] = [];
  const containers = new Map<string, AppContainer & { healthy: boolean }>();
  const deployments = new Map<string, Deployment>();
  const incidents: Incident[] = [];
  const world = {
    log,
    containers,
    deployments,
    incidents,
    traffic: undefined as string | undefined,
    startsHealthy: true,
    stoppedFollowing: [] as string[],
    broken: new Set<Part>(),
    at: (when: number, action: () => void) => void events.push({ at: when, action }),
    seconds: () => seconds,
  };
  const breakIf = (part: Part) => {
    if (world.broken.has(part)) throw new Error(`${part} is broken (${SECRET})`);
  };
  const find = (state: (d: Deployment) => boolean) => [...deployments.values()].find(state);
  const urlOf = (id: string) => `http://${id}`;
  const add = (id: string, healthy = true) =>
    containers.set(id, { url: urlOf(id), running: true, exit: "exited with code 1", healthy });

  const parts: ReleaserParts = {
    store: {
      saveDeployment: async (d) => void deployments.set(d.id, d),
      saveNewLive: async (d) => {
        deployments.set(d.id, d);
        log.push(`${d.id} is live`);
      },
      saveFailure: async (d, incident) => {
        deployments.set(d.id, d);
        if (incident) incidents.push(incident);
        log.push(`${d.id} is ${d.state}`);
      },
      findLive: async () => find((d) => d.state === "live"),
      findInProgress: async () =>
        find((d) => ["building", "starting", "checking", "watching"].includes(d.state)),
      findDeployment: async (id) => deployments.get(id),
      listApps: async () => [app],
    },
    containers: {
      start: async ({ deploymentId }) => {
        add(deploymentId, world.startsHealthy);
        breakIf("start");
        return urlOf(deploymentId);
      },
      find: async (_app, id) => containers.get(id),
      readLogs: async (_app, id) => (containers.has(id) ? `logs of ${id}: ${SECRET}` : ""),
      followLogs: (_app, id, onLine) => {
        onLine(`${id} says ${SECRET}`);
        return () => void world.stoppedFollowing.push(id);
      },
      keepRunning: async (_app, id) => void log.push(`keep ${id} running`),
      startAgain: async (_app, id) => {
        containers.get(id)!.running = true;
        log.push(`start ${id} again`);
      },
      remove: async (_app, id) => {
        if (containers.delete(id)) log.push(`remove ${id}`);
      },
      removeImage: async () => {},
      listDeploymentIds: async () => [...containers.keys()],
    },
    router: {
      pointTo: async (_app, url) => {
        breakIf("caddy");
        const id = url.replace("http://", "");
        if (world.traffic !== id) log.push(`traffic to ${id}`);
        world.traffic = id;
        if (id === NEW) breakIf("caddy reply");
      },
      remove: async () => {
        if (world.traffic) log.push("traffic to nobody");
        world.traffic = undefined;
      },
    },
    readEnv: async () => {
      breakIf("env");
      return { TOKEN: SECRET };
    },
    checkDirectly: async (_app, url) => {
      const ok = containers.get(url.replace("http://", ""))?.healthy ?? false;
      return { ok, detail: ok ? "HTTP 200" : "HTTP 503" };
    },
    checkAsVisitor: async () => {
      const ok = containers.get(world.traffic ?? "")?.healthy ?? false;
      return { ok, detail: ok ? "HTTP 200" : "HTTP 500" };
    },
    now: () => new Date(seconds * 1000),
    sleep: async (ms, signal) => {
      signal?.throwIfAborted();
      seconds += ms / 1000;
      for (const event of events.splice(0)) {
        if (event.at <= seconds) event.action();
        else events.push(event);
      }
      signal?.throwIfAborted();
    },
    say: () => {},
    policy: DEFAULT_HEALTH_POLICY,
    startupIntervalMs: 1000,
    watchIntervalMs: 5000,
  };

  const releaser = new Releaser(parts);
  const newDeployment = (id: string) =>
    Deployment.queue({ id, appId: app.id, commitSha: "a".repeat(40), at: new Date(0) });
  return Object.assign(world, {
    releaser,
    addLive() {
      const d = newDeployment(OLD);
      d.startBuild(new Date(0));
      d.startContainer(new Date(0));
      d.startChecks(new Date(0));
      d.startWatch(new Date(0));
      d.confirmLive(new Date(0));
      deployments.set(OLD, d);
      add(OLD);
      world.traffic = OLD;
    },
    /** What a worker that was killed in this state leaves behind. */
    addUnfinished(state: "building" | "starting" | "checking" | "watching") {
      const d = newDeployment(NEW);
      d.startBuild(new Date(0));
      if (state !== "building") d.startContainer(new Date(0));
      if (state === "checking" || state === "watching") d.startChecks(new Date(0));
      if (state === "watching") d.startWatch(new Date(0));
      deployments.set(NEW, d);
      if (state !== "building") add(NEW);
      if (state === "watching") world.traffic = NEW;
      return d;
    },
    async release(signal?: AbortSignal) {
      const deployment = newDeployment(NEW);
      const output: string[] = [];
      await releaser.release({
        app,
        deployment,
        buildImage: async (onLog) => {
          onLog(`building with ${SECRET}`);
          breakIf("build");
          return "image";
        },
        onLog: (line) => output.push(line),
        signal,
      });
      return { deployment, output };
    },
  });
}

describe("a release", () => {
  it("replaces the old version only after the whole watch", async () => {
    const world = createWorld();
    world.addLive();
    world.at(299, () => world.log.push("299 seconds"));
    const { deployment } = await world.release();

    expect(deployment.state).toBe("live");
    expect(world.deployments.get(OLD)?.state).toBe("superseded");
    expect(world.log).toEqual([
      "traffic to new",
      "299 seconds",
      "new is live",
      "keep new running",
      "remove old",
    ]);
    expect(world.incidents).toEqual([]);
  });

  it("shows what the app prints until the release is over, without secrets", async () => {
    const world = createWorld();
    const { output } = await world.release();
    expect(output).toEqual(["building with [redacted]", "new says [redacted]"]);
    expect(world.stoppedFollowing).toEqual([NEW]);
  });

  it("never gets traffic when the build fails, and opens no incident", async () => {
    const world = createWorld();
    world.addLive();
    world.broken.add("build");
    const { deployment, output } = await world.release();

    expect(deployment.state).toBe("build_failed");
    expect(world.log).toEqual(["new is build_failed"]);
    expect(world.incidents).toEqual([]);
    expect(output).toEqual(["building with [redacted]"]); // nothing ran, so the app said nothing
    expect(deployment.failureReason).toBe("build is broken ([redacted])");
  });

  it("never gets traffic when it stays unhealthy", async () => {
    const world = createWorld();
    world.addLive();
    world.startsHealthy = false;
    const { deployment } = await world.release();

    expect(deployment.state).toBe("release_failed");
    expect(deployment.failureReason).toBe(
      "Not healthy within 60 seconds (last check: HTTP 503)",
    );
    expect(world.log).not.toContain("traffic to new");
    expect(world.traffic).toBe(OLD);
    expect([...world.containers.keys()]).toEqual([OLD]);
  });

  it("puts traffic back when Caddy switched but its answer got lost", async () => {
    const world = createWorld();
    world.addLive();
    world.broken.add("caddy reply");
    const { deployment } = await world.release();
    expect(deployment.state).toBe("release_failed");
    expect(world.traffic).toBe(OLD);
  });

  it("does not wait for the time limit when the app crashes while starting", async () => {
    const world = createWorld();
    world.startsHealthy = false;
    world.at(3, () => (world.containers.get(NEW)!.running = false));
    const { deployment } = await world.release();
    expect(deployment.failureReason).toBe("exited with code 1");
    expect(world.seconds()).toBe(3);
  });

  it("keeps the logs of a container that could not start, then removes it", async () => {
    const world = createWorld();
    world.broken.add("start");
    const { deployment } = await world.release();
    expect(deployment.state).toBe("release_failed");
    expect(world.incidents[0]?.props.logs).toBe("logs of new: [redacted]");
    expect(world.containers.size).toBe(0);
  });
});

describe("a rollback", () => {
  it("restores traffic first, then records it, then removes the bad version", async () => {
    const world = createWorld();
    world.addLive();
    world.at(100, () => (world.containers.get(NEW)!.healthy = false));
    const { deployment } = await world.release();

    expect(world.log).toEqual([
      "traffic to new",
      "traffic to old",
      "keep old running",
      "new is rolled_back",
      "remove new",
    ]);
    expect(deployment.restoredDeploymentId).toBe(OLD);
    expect(world.deployments.get(OLD)?.state).toBe("live");
    // Broken at 100s, noticed on the third failed check in a row, 5 seconds apart.
    expect(world.seconds()).toBeLessThanOrEqual(115);
    expect(world.incidents.map((i) => i.props)).toMatchObject([
      {
        outcome: "rolled_back",
        reason: "3 health checks failed in a row (last: HTTP 500)",
        logs: "logs of new: [redacted]",
        restoredDeploymentId: OLD,
      },
    ]);
  });

  it("happens at once when the new version crashes", async () => {
    const world = createWorld();
    world.addLive();
    world.at(50, () => (world.containers.get(NEW)!.running = false));
    const { deployment } = await world.release();
    expect(deployment.state).toBe("rolled_back");
    expect(world.seconds()).toBeLessThanOrEqual(55);
  });

  it("starts the old version again if it had stopped", async () => {
    const world = createWorld();
    world.addLive();
    world.at(100, () => {
      world.containers.get(OLD)!.running = false;
      world.containers.get(NEW)!.healthy = false;
    });
    await world.release();
    expect(world.log).toContain("start old again");
    expect(world.containers.get(OLD)?.running).toBe(true);
    expect(world.traffic).toBe(OLD);
  });

  it("is not claimed when there is no older version", async () => {
    const world = createWorld();
    world.at(100, () => (world.containers.get(NEW)!.healthy = false));
    const { deployment } = await world.release();
    expect(deployment.state).toBe("release_failed");
    expect(world.traffic).toBeUndefined();
  });

  it("is not claimed when the older container is missing", async () => {
    const world = createWorld();
    world.addLive();
    world.at(100, () => {
      world.containers.delete(OLD);
      world.containers.get(NEW)!.healthy = false;
    });
    const { deployment } = await world.release();
    expect(deployment.state).toBe("release_failed");
    expect(deployment.failureReason).toContain("its container is missing");
  });

  it("is not recorded while Caddy is down, and is finished by the next worker", async () => {
    const world = createWorld();
    world.addLive();
    world.at(100, () => {
      world.containers.get(NEW)!.healthy = false;
      world.broken.add("caddy");
    });
    await expect(world.release()).rejects.toThrow("caddy is broken");
    expect(world.deployments.get(NEW)?.state).toBe("watching");
    expect(world.containers.has(NEW)).toBe(true);

    world.broken.clear();
    await world.releaser.recover();
    expect(world.deployments.get(NEW)?.state).toBe("rolled_back");
    expect(world.traffic).toBe(OLD);
  });
});

describe("recovery after the worker stopped", () => {
  it.each([
    ["building", "build_failed"],
    ["starting", "release_failed"],
    ["checking", "release_failed"],
  ] as const)("while %s ends as %s, with traffic on the old version", async (state, ending) => {
    const world = createWorld();
    world.addLive();
    const unfinished = world.addUnfinished(state);
    if (state === "checking") world.traffic = NEW; // killed between the switch and saving it
    await world.releaser.recover();

    expect(unfinished.state).toBe(ending);
    expect(unfinished.failureReason).toBe(`Holdfast stopped while this release was ${state}`);
    expect(world.traffic).toBe(OLD);
    expect([...world.containers.keys()]).toEqual([OLD]);
  });

  it("continues a watch and goes live", async () => {
    const world = createWorld();
    world.addLive();
    const unfinished = world.addUnfinished("watching");
    await world.releaser.recover();
    expect(unfinished.state).toBe("live");
    expect([...world.containers.keys()]).toEqual([NEW]);
  });

  it("rolls back when the watched version died in the meantime", async () => {
    const world = createWorld();
    world.addLive();
    const unfinished = world.addUnfinished("watching");
    world.containers.get(NEW)!.running = false;
    await world.releaser.recover();
    expect(unfinished.state).toBe("rolled_back");
    expect(world.traffic).toBe(OLD);
    expect(unfinished.failureReason).toMatch(/server may have restarted.*exited with code 1$/);
  });

  it("stopping during a watch records nothing, so it can continue later", async () => {
    const world = createWorld();
    world.addLive();
    const stop = new AbortController();
    world.at(100, () => stop.abort());
    await expect(world.release(stop.signal)).rejects.toThrow();
    expect(world.deployments.get(NEW)?.state).toBe("watching");

    await world.releaser.recover();
    expect(world.deployments.get(NEW)?.state).toBe("live");
  });

  it("points Caddy at the live version again and starts it if needed", async () => {
    const world = createWorld();
    world.addLive();
    world.traffic = undefined;
    world.containers.get(OLD)!.running = false;
    await world.releaser.recover();
    expect(world.log).toEqual(["start old again", "traffic to old", "keep old running"]);
  });

  it("removes finished leftovers, but no container it doesn't know", async () => {
    const world = createWorld();
    world.addLive();
    const leftover = world.addUnfinished("checking");
    leftover.fail({ reason: "broken", at: new Date(0) });
    world.containers.set("stranger", { ...world.containers.get(OLD)! });
    await world.releaser.recover();
    expect([...world.containers.keys()]).toEqual([OLD, "stranger"]);
  });

  it("withholds logs when the secrets can't be read", async () => {
    const world = createWorld();
    world.addUnfinished("checking");
    world.broken.add("env");
    await world.releaser.recover();
    expect(JSON.stringify(world.incidents)).not.toContain(SECRET);
    expect(world.incidents[0]?.props.logs).toContain("withheld");
  });
});
