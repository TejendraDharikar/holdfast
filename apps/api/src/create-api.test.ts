import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import { App, type Deployment } from "@holdfast/core";
import { afterEach, describe, expect, it } from "vitest";
import { createApi } from "./create-api.ts";

const SECRET = "test-secret";
const SHA = "a".repeat(40);
const closers: (() => void)[] = [];
afterEach(() => closers.splice(0).forEach((close) => close()));

const app = (name: string, repo: string, branch = "main") =>
  App.create({
    id: name,
    name,
    repo,
    branch,
    dockerfilePath: "Dockerfile",
    containerPort: 3000,
    healthPath: "/",
  });

async function start(options: { redisDown?: boolean; databaseDown?: boolean } = {}) {
  const saved = new Map<string, Deployment>();
  const notified: string[] = [];
  const logs: string[] = [];
  const api = createApi({
    store: {
      listApps: async () => {
        if (options.databaseDown) throw new Error("password for holdfast is wrong");
        return [app("shop", "Octo/Shop"), app("shop-test", "octo/shop", "test"), app("blog", "octo/blog")];
      },
      addQueued: async (deployment) => {
        if (saved.has(deployment.id)) return false;
        saved.set(deployment.id, deployment);
        return true;
      },
      ...unused,
    },
    notifier: {
      notify: async (appId) => {
        if (options.redisDown) throw new Error("connection refused");
        notified.push(appId);
      },
    },
    webhookSecret: SECRET,
    dashboardPassword: "not used in this file",
    appUrl: () => "",
    now: () => new Date(0),
    log: (message) => logs.push(message),
  });
  const server = api.listen(0, "127.0.0.1");
  closers.push(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const send = async (
    payload: unknown,
    headers: Record<string, string | undefined> = {},
  ): Promise<{ status: number; json: any }> => {
    const body = typeof payload === "string" ? payload : JSON.stringify(payload);
    const signature = `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;
    const all = {
      "content-type": "application/json",
      "x-github-event": "push",
      "x-github-delivery": "delivery-1",
      "x-hub-signature-256": signature,
      ...headers,
    };
    const response = await fetch(`${url}/webhooks/github`, {
      method: "POST",
      body,
      headers: Object.entries(all).filter((pair): pair is [string, string] => pair[1] !== undefined),
    });
    return { status: response.status, json: await response.json() };
  };
  return { url, send, saved, notified, logs };
}

/** The webhook must not need any of these. The dashboard has its own tests. */
const notUsed = () => Promise.reject(new Error("not used here"));
const unused = {
  findApp: notUsed,
  findLive: notUsed,
  listDeployments: notUsed,
  findDeployment: notUsed,
  listIncidents: notUsed,
  findIncident: notUsed,
  readLogLines: notUsed,
  readMetrics: notUsed,
};

const push = (changes: object = {}) => ({
  ref: "refs/heads/main",
  after: SHA,
  repository: { full_name: "octo/shop" },
  ...changes,
});

describe("POST /webhooks/github", () => {
  it("queues a deployment for the app on that repo and branch, and tells the worker", async () => {
    const { send, saved, notified } = await start();
    const { status, json } = await send(push());
    expect(status).toBe(202);
    const [deployment] = saved.values();
    expect(json).toEqual({ queued: [deployment?.id] });
    expect(deployment).toMatchObject({ appId: "shop", commitSha: SHA, state: "queued" });
    expect(notified).toEqual(["shop"]);
  });

  it("queues nothing twice when GitHub sends the same delivery again", async () => {
    const { send, saved, notified } = await start();
    await send(push());
    expect(await send(push())).toEqual({ status: 202, json: { queued: [] } });
    expect(saved.size).toBe(1);
    expect(notified).toEqual(["shop", "shop"]); // the first message may have been lost
    await send(push(), { "x-github-delivery": "delivery-2" });
    expect(saved.size).toBe(2);
  });

  it.each([
    ["no signature", { "x-hub-signature-256": undefined }],
    ["a malformed signature", { "x-hub-signature-256": "sha256=abc" }],
    ["a wrong signature", { "x-hub-signature-256": `sha256=${"0".repeat(64)}` }],
  ])("refuses %s", async (_name, headers) => {
    const { send, saved } = await start();
    expect((await send(push(), headers)).status).toBe(401);
    expect(saved.size).toBe(0);
  });

  it.each([
    ["another branch", push({ ref: "refs/heads/other" })],
    ["a tag named like the branch", push({ ref: "refs/tags/main" })],
    ["another repo", push({ repository: { full_name: "octo/other" } })],
    ["a deleted branch", push({ deleted: true, after: "0".repeat(40) })],
  ])("ignores %s", async (_name, payload) => {
    const { send, saved } = await start();
    expect(await send(payload)).toEqual({ status: 202, json: { queued: [] } });
    expect(saved.size).toBe(0);
  });

  it("answers GitHub's ping", async () => {
    const { send } = await start();
    const answer = await send({ zen: "Keep it logically awesome." }, { "x-github-event": "ping" });
    expect(answer).toEqual({ status: 200, json: { ignored: "ping event" } });
  });

  it.each([
    ["not JSON", "payload=%7B%7D"],
    ["missing fields", { ref: "refs/heads/main" }],
    ["a commit that is not a SHA", push({ after: "--upload-pack=evil" })],
  ])("refuses a signed body with %s", async (_name, payload) => {
    const { send } = await start();
    expect((await send(payload)).status).toBe(400);
  });

  it("still accepts the push when Redis is down", async () => {
    const { send, saved } = await start({ redisDown: true });
    expect((await send(push())).status).toBe(202);
    expect(saved.size).toBe(1);
  });

  it("hides internal errors from the sender", async () => {
    const { send, logs } = await start({ databaseDown: true });
    expect(await send(push())).toEqual({ status: 500, json: { error: "Something went wrong" } });
    expect(logs.join()).toContain("password for holdfast is wrong");
  });
});

it("answers health checks, and 404 elsewhere", async () => {
  const { url } = await start();
  expect((await fetch(`${url}/healthz`)).status).toBe(200);
  expect((await fetch(`${url}/webhooks/github`)).status).toBe(404);
});
