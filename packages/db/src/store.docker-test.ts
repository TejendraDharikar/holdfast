import { randomUUID } from "node:crypto";
import { App, Deployment, Incident } from "@holdfast/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Store, takeWorkerLock } from "./index.ts";
import { createTestDatabase } from "./test-database.ts";

const SHA = "c".repeat(40);
const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds));

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let store: Store;
beforeAll(async () => {
  database = await createTestDatabase();
  store = new Store(database.url);
});
afterAll(async () => {
  await store.close();
  await database.drop();
});

async function newApp(): Promise<App> {
  const id = randomUUID();
  const app = App.create({
    id,
    name: id,
    repo: "local/test",
    branch: "main",
    dockerfilePath: "Dockerfile",
    containerPort: 3000,
    healthPath: "/",
    envFile: "/etc/holdfast/test.env",
  });
  await store.saveApp(app);
  return app;
}

function building(app: App): Deployment {
  const d = Deployment.queue({ id: randomUUID(), appId: app.id, commitSha: SHA, at: at(0) });
  d.startBuild(at(1));
  return d;
}

function watching(app: App): Deployment {
  const d = building(app);
  d.startContainer(at(2));
  d.startChecks(at(3));
  d.startWatch(at(4));
  return d;
}

describe("Store", () => {
  it("gives back the app and deployment it was given, after several saves", async () => {
    const app = await newApp();
    const d = building(app);
    await store.saveDeployment(d);
    d.startContainer(at(2));
    await store.saveDeployment(d);

    expect(await store.listApps()).toContainEqual(app);
    expect(await store.findDeployment(d.id)).toEqual(d);
    expect(await store.findInProgress(app.id)).toEqual(d);
    expect(await store.findLive(app.id)).toBeUndefined();
  });

  it("replaces the live version", async () => {
    const app = await newApp();
    const first = watching(app);
    first.confirmLive(at(5));
    await store.saveNewLive(first, undefined);

    const second = watching(app);
    await store.saveDeployment(second);
    second.confirmLive(at(6));
    first.supersede(at(6));
    await store.saveNewLive(second, first);

    expect(await store.findLive(app.id)).toEqual(second);
    expect((await store.findDeployment(first.id))?.state).toBe("superseded");
    expect(await store.findInProgress(app.id)).toBeUndefined();
  });

  it("refuses a second live version and changes nothing", async () => {
    const app = await newApp();
    const [first, second] = [watching(app), watching(app)];
    first.confirmLive(at(5));
    second.confirmLive(at(5));
    await store.saveNewLive(first, undefined);

    await expect(store.saveNewLive(second, undefined)).rejects.toThrow();
    expect(await store.findLive(app.id)).toEqual(first);
    expect(await store.findDeployment(second.id)).toBeUndefined();
  });

  it("refuses a second release in progress for one app, but not for another", async () => {
    const [app, other] = [await newApp(), await newApp()];
    await store.saveDeployment(building(app));
    await expect(store.saveDeployment(watching(app))).rejects.toThrow();
    await expect(store.saveDeployment(building(other))).resolves.toBeUndefined();
  });

  it("adds a queued deployment once, and lists waiting ones oldest first", async () => {
    const app = await newApp();
    const queue = (seconds: number) =>
      Deployment.queue({ id: randomUUID(), appId: app.id, commitSha: SHA, at: at(seconds) });
    const [later, earlier] = [queue(5), queue(1)];

    expect(await store.addQueued(later)).toBe(true);
    expect(await store.addQueued(earlier)).toBe(true);
    expect(await store.addQueued(later)).toBe(false);
    expect(await store.listQueued(app.id)).toEqual([earlier, later]);
    expect(await store.listAppIdsWithWork()).toContain(app.id);
  });

  it("does not put a finished deployment back in the queue", async () => {
    const app = await newApp();
    const d = Deployment.queue({ id: randomUUID(), appId: app.id, commitSha: SHA, at: at(0) });
    await store.addQueued(d);
    d.supersede(at(1));
    await store.saveDeployment(d);

    const again = Deployment.queue({ id: d.id, appId: app.id, commitSha: SHA, at: at(2) });
    expect(await store.addQueued(again)).toBe(false);
    expect((await store.findDeployment(d.id))?.state).toBe("superseded");
    expect(await store.listAppIdsWithWork()).not.toContain(app.id);
  });

  it("stores a complete incident, even when the logs contain a NUL character", async () => {
    const app = await newApp();
    const d = watching(app);
    const previousLiveId = randomUUID();
    d.fail({ reason: "HTTP 500", at: at(9), previousLiveId });
    const incident = Incident.open({ id: randomUUID(), deployment: d, logs: "a\0b", at: at(9) });
    await store.saveFailure(d, incident);

    const [stored] = await store.listIncidents(app.id);
    expect(stored?.props).toEqual({ ...incident.props, logs: "ab" });
    expect(await store.findDeployment(d.id)).toEqual(d);
  });

  it("does not save a failure when its incident cannot be saved", async () => {
    const app = await newApp();
    const d = watching(app);
    await store.saveDeployment(d);
    d.fail({ reason: "HTTP 500", at: at(9) });
    const incident = Incident.open({ id: "not-a-uuid", deployment: d, logs: "", at: at(9) });

    await expect(store.saveFailure(d, incident)).rejects.toThrow();
    expect((await store.findDeployment(d.id))?.state).toBe("watching");
  });
});

describe("log lines", () => {
  it("are read in order from any position, and stored once", async () => {
    const app = await newApp();
    const d = building(app);
    await store.saveDeployment(d);
    expect(await store.lastLogPosition(d.id)).toBe(-1);

    const lines = ["a", "b\0", "c"].map((text, position) => ({
      position,
      kind: position === 0 ? ("step" as const) : ("output" as const),
      text,
      at: at(position),
    }));
    await store.addLogLines(d.id, lines);
    await store.addLogLines(d.id, lines.slice(2)); // sent again after a lost answer

    const all = await store.readLogLines(d.id, -1, 10);
    expect(all).toEqual([lines[0], { ...lines[1], text: "b" }, lines[2]]);
    expect(await store.readLogLines(d.id, 0, 1)).toEqual([all[1]]);
    expect(await store.lastLogPosition(d.id)).toBe(2);
  });
});

it("lists the newest deployments and finds an incident by deployment", async () => {
  const app = await newApp();
  const queue = (seconds: number) =>
    Deployment.queue({ id: randomUUID(), appId: app.id, commitSha: SHA, at: at(seconds) });
  const [first, second, third] = [queue(1), queue(2), queue(3)];
  for (const d of [second, third, first]) await store.addQueued(d);
  expect(await store.listDeployments(app.id, 2)).toEqual([third, second]);
  expect(await store.findIncident(first.id)).toBeUndefined();
});

describe("takeWorkerLock", () => {
  it("lets in one worker at a time", async () => {
    const release = await takeWorkerLock(database.url);
    await expect(takeWorkerLock(database.url)).rejects.toThrow("already running");
    await release();
    const releaseAgain = await takeWorkerLock(database.url);
    await releaseAgain();
  });
});

describe("readMetrics", () => {
  it("counts how releases ended, also after they were replaced", async () => {
    const app = await newApp();
    const mine = <T extends { appId: string }>(rows: T[]) => rows.filter((r) => r.appId === app.id);
    const first = watching(app);
    first.confirmLive(at(5));
    await store.saveNewLive(first, undefined);
    const second = watching(app);
    second.confirmLive(at(6));
    first.supersede(at(6));
    await store.saveNewLive(second, first);

    let metrics = await store.readMetrics();
    expect(mine(metrics.releases)).toEqual([{ appId: app.id, result: "live", count: 2 }]);
    expect(mine(metrics.lastRelease)).toEqual([{ appId: app.id, seconds: 4 }]);
    expect(mine(metrics.unfinished)).toEqual([]);

    await store.saveDeployment(building(app));
    metrics = await store.readMetrics();
    expect(mine(metrics.unfinished)).toEqual([{ appId: app.id, since: at(0) }]);
  });

  it("knows whether a worker is running", async () => {
    expect((await store.readMetrics()).workerRunning).toBe(false);
    const release = await takeWorkerLock(database.url);
    expect((await store.readMetrics()).workerRunning).toBe(true);
    await release();
    await expect.poll(async () => (await store.readMetrics()).workerRunning).toBe(false);
  });
});
