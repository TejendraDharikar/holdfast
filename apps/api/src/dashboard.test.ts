import type { AddressInfo } from "node:net";
import { App, Deployment, Incident } from "@holdfast/core";
import type { LogLine } from "@holdfast/db";
import { afterEach, describe, expect, it } from "vitest";
import { createApi } from "./create-api.ts";

const PASSWORD = "correct horse battery";
const ID = "11111111-1111-4111-8111-111111111111";
const at = (seconds: number) => new Date(seconds * 1000);
const closers: (() => void)[] = [];
afterEach(() => closers.splice(0).forEach((close) => close()));

const shop = App.create({
  id: "shop",
  name: "shop",
  repo: "octo/shop",
  branch: "main",
  dockerfilePath: "Dockerfile",
  containerPort: 3000,
  healthPath: "/",
  envFile: "/etc/secret-place/shop.env",
});

const { envFile: _envFile, ...shopProps } = shop;
const localApp = App.create({ ...shopProps, id: "local", name: "local", repo: "local/local" });

async function start() {
  const deployments: Deployment[] = [];
  const lines: LogLine[] = [];
  const incidents: Incident[] = [];
  const woken: string[] = [];
  const world = { deployments, lines, incidents, woken, time: at(0), reads: [] as number[] };
  const api = createApi({
    store: {
      listApps: async () => [shop],
      findApp: async (id) => [shop, localApp].find((app) => app.id === id),
      findLive: async () => deployments.find((d) => d.state === "live"),
      listDeployments: async (_id, limit) => deployments.toReversed().slice(0, limit),
      findDeployment: async (id) => deployments.find((d) => d.id === id),
      listIncidents: async () => incidents,
      findIncident: async (id) => incidents.find((i) => i.props.deploymentId === id),
      readLogLines: async (_id, position, limit) => {
        world.reads.push(position);
        return lines.filter((line) => line.position > position).slice(0, limit);
      },
      addQueued: async (d) => deployments.push(d) > 0,
      readMetrics: async () => ({
        workerRunning: true,
        releases: [{ appId: "shop", result: "live", count: 3 }],
        lastRelease: [{ appId: "shop", seconds: 12.5 }],
        unfinished: [{ appId: "shop", since: at(100) }],
      }),
    },
    notifier: { notify: async (appId) => void woken.push(appId) },
    webhookSecret: "webhook secret",
    dashboardPassword: PASSWORD,
    appUrl: ({ name }) => `https://${name}.example.com`,
    now: () => world.time,
    log: () => {},
  });
  const server = api.listen(0, "127.0.0.1");
  closers.push(() => {
    server.close();
    server.closeAllConnections();
  });
  await new Promise((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const own = { "x-holdfast": "dashboard" };
  const signIn = (password: string, headers: Record<string, string> = {}) =>
    fetch(`${url}/api/session`, {
      method: "POST",
      body: JSON.stringify({ password }),
      headers: { "content-type": "application/json", ...own, ...headers },
    });
  const signedIn = await signIn(PASSWORD);
  const cookie = signedIn.headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, init: RequestInit = {}) =>
    fetch(url + path, { ...init, headers: { cookie, ...own, ...init.headers } });
  return Object.assign(world, { url, cookie, signIn, call });
}

function deployment(id = ID, last: "queued" | "watching" | "live" | "rolled_back" = "live") {
  const d = Deployment.queue({ id, appId: "shop", commitSha: "a".repeat(40), at: at(0) });
  if (last === "queued") return d;
  d.startBuild(at(1));
  d.startContainer(at(2));
  d.startChecks(at(3));
  d.startWatch(at(4));
  if (last === "live") d.confirmLive(at(5));
  if (last === "rolled_back") d.fail({ reason: "HTTP 500", at: at(5), previousLiveId: "old" });
  return d;
}

describe("signing in", () => {
  it("is needed for everything the dashboard shows or changes", async () => {
    const { url } = await start();
    for (const path of ["overview", "apps/shop", `deployments/${ID}`, `deployments/${ID}/stream`]) {
      expect((await fetch(`${url}/api/${path}`)).status, path).toBe(401);
    }
    const headers = { "x-holdfast": "dashboard" };
    const change = await fetch(`${url}/api/apps/shop/deployments`, { method: "POST", headers });
    expect(change.status).toBe(401);
  });

  it("gives a cookie that scripts and other sites can't use", async () => {
    const { signIn } = await start();
    const cookie = (await signIn(PASSWORD)).headers.get("set-cookie");
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).not.toMatch(/Secure|Domain/);
    const overHttps = await signIn(PASSWORD, { "x-forwarded-proto": "https" });
    expect(overHttps.headers.get("set-cookie")).toMatch(/Secure/);
  });

  it("refuses a wrong password", async () => {
    const { signIn } = await start();
    const response = await signIn("wrong");
    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("refuses a changed or expired cookie", async () => {
    const world = await start();
    const [name, value] = world.cookie.split("=") as [string, string];
    const [expires, signature] = value.split(".") as [string, string];
    const later = `${name}=${Number(expires) + 1}.${signature}`;
    const response = await fetch(`${world.url}/api/overview`, { headers: { cookie: later } });
    expect(response.status).toBe(401);

    expect((await world.call("/api/overview")).status).toBe(200);
    world.time = new Date(Number(expires) + 1);
    expect((await world.call("/api/overview")).status).toBe(401);
  });

  it("does not let another website make changes, even with the cookie", async () => {
    const { url, cookie, deployments } = await start();
    deployments.push(deployment());
    const response = await fetch(`${url}/api/apps/shop/deployments`, {
      method: "POST",
      headers: { cookie },
    });
    expect(response.status).toBe(403);
    expect(deployments).toHaveLength(1);
  });
});

it("allows certificates for apps that exist, and nothing else", async () => {
  const { url } = await start();
  const ask = async (query: string) => (await fetch(`${url}/internal/certificate${query}`)).status;
  expect(await ask("?domain=shop.example.com")).toBe(200);
  for (const query of ["?domain=other.example.com", "?domain=shop.evil.com", "?domain=", ""]) {
    expect(await ask(query), query).toBe(404);
  }
});

describe("monitoring", () => {
  it("shows the numbers in Prometheus's format, including the zeros", async () => {
    const { url } = await start();
    const response = await fetch(`${url}/metrics`);
    expect(response.headers.get("content-type")).toContain("text/plain");
    const lines = (await response.text()).split("\n").filter((line) => /^[^#]/.test(line));
    expect(lines).toEqual([
      "holdfast_worker_up 1",
      'holdfast_releases_total{app="shop",result="live"} 3',
      'holdfast_releases_total{app="shop",result="build_failed"} 0',
      'holdfast_releases_total{app="shop",result="release_failed"} 0',
      'holdfast_releases_total{app="shop",result="rolled_back"} 0',
      'holdfast_last_release_duration_seconds{app="shop"} 12.5',
      'holdfast_unfinished_release_queued_timestamp_seconds{app="shop"} 100',
    ]);
  });

  it("lists an app to check only once it has a live version", async () => {
    const { url, deployments } = await start();
    const probes = async () => (await fetch(`${url}/internal/probes`)).json();
    expect(await probes()).toEqual([]);
    deployments.push(deployment());
    expect(await probes()).toEqual([
      { targets: ["shop.example.com"], labels: { app: "shop", __health_path: "/" } },
    ]);
  });
});

describe("pages", () => {
  it("shows apps with their live and latest deployment, but not where secrets are", async () => {
    const { call, deployments } = await start();
    deployments.push(deployment());
    const text = await (await call("/api/overview")).text();
    expect(JSON.parse(text).apps).toMatchObject([
      {
        name: "shop",
        url: "https://shop.example.com",
        live: { id: ID, state: "live", settled: true },
        latest: { id: ID },
      },
    ]);
    expect(text).not.toContain("secret-place");
  });

  it("shows a failed deployment with its incident", async () => {
    const { call, deployments, incidents } = await start();
    const failed = deployment(ID, "rolled_back");
    deployments.push(failed);
    incidents.push(Incident.open({ id: "i1", deployment: failed, logs: "boom", at: at(6) }));
    expect(await (await call(`/api/deployments/${ID}`)).json()).toMatchObject({
      deployment: { state: "rolled_back", restoredDeploymentId: "old" },
      incident: { reason: "HTTP 500", logs: "boom", openedAt: at(6).toISOString() },
    });
    const page = (await (await call("/api/apps/shop")).json()) as any;
    expect(page.incidents[0]).not.toHaveProperty("logs");
  });

  it.each(["/api/apps/other", "/api/deployments/not-an-id", `/api/deployments/${ID}`, "/api/other"])(
    "answers 404 for %s",
    async (path) => {
      const { call } = await start();
      expect((await call(path)).status).toBe(404);
    },
  );
});

describe("deploying again", () => {
  const post = { method: "POST" };

  it("queues the last commit and wakes the worker, once per release", async () => {
    const { call, deployments, woken } = await start();
    deployments.push(deployment());
    const first = await call("/api/apps/shop/deployments", post);
    expect(first.status).toBe(202);
    const { id } = (await first.json()) as { id: string };
    expect(deployments.at(-1)).toMatchObject({ id, commitSha: "a".repeat(40), state: "queued" });
    expect(woken).toEqual(["shop"]);

    const second = await call("/api/apps/shop/deployments", post);
    expect(await second.json()).toEqual({ id });
    expect(deployments).toHaveLength(2);
  });

  it("is refused for an app the worker can't fetch", async () => {
    const { call, deployments } = await start();
    deployments.push(deployment());
    expect((await call("/api/apps/local/deployments", post)).status).toBe(409);
    expect(deployments).toHaveLength(1);
  });

  it("explains when there is nothing to deploy yet", async () => {
    const { call } = await start();
    expect((await call("/api/apps/shop/deployments", post)).status).toBe(409);
  });
});

describe("the live stream", () => {
  const line = (position: number, text: string): LogLine => ({
    position,
    kind: "output",
    text,
    at: at(position),
  });

  async function* events(response: Response) {
    let buffer = "";
    for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      for (let end; (end = buffer.indexOf("\n\n")) >= 0; buffer = buffer.slice(end + 2)) {
        const fields = Object.fromEntries(
          buffer.slice(0, end).split("\n").map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 2)]),
        );
        if (fields["event"]) {
          yield { event: fields["event"], id: fields["id"], data: JSON.parse(fields["data"]!) };
        }
      }
    }
  }

  it("sends what exists, then what is new, then ends after the release", async () => {
    const { call, deployments, lines } = await start();
    const d = deployment(ID, "watching");
    deployments.push(d);
    lines.push(line(0, "a"), line(1, "b\nevent: fake"));

    const response = await call(`/api/deployments/${ID}/stream`);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    const seen: string[] = [];
    for await (const { event, id, data } of events(response)) {
      if (event === "lines") seen.push(`${id}: ${data.map((l: LogLine) => l.text).join()}`);
      else seen.push(event === "deployment" ? data.state : event);
      if (seen.length === 2) {
        lines.push(line(2, "c"));
        d.confirmLive(at(9));
      }
    }
    expect(seen).toEqual(["watching", "1: a,b\nevent: fake", "live", "2: c", "end"]);
  }, 10_000);

  it("continues where a dropped connection stopped", async () => {
    const { call, deployments, lines } = await start();
    deployments.push(deployment());
    lines.push(line(0, "a"), line(1, "b"), line(2, "c"));
    const response = await call(`/api/deployments/${ID}/stream`, { headers: { "last-event-id": "1" } });
    for await (const { event, data } of events(response)) {
      if (event !== "lines") continue;
      expect(data.map((l: LogLine) => l.text)).toEqual(["c"]);
      break;
    }
  });

  it("stops reading the database when the browser leaves", async () => {
    const world = await start();
    world.deployments.push(deployment(ID, "watching"));
    const leave = new AbortController();
    const response = await world.call(`/api/deployments/${ID}/stream`, { signal: leave.signal });
    await response.body!.getReader().read();
    leave.abort();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const before = world.reads.length;
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(world.reads.length).toBe(before);
  });
});
