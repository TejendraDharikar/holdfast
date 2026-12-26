import { App } from "@holdfast/core";
import { afterAll, expect, it } from "vitest";
import { Router } from "./router.ts";

const settings = { adminUrl: "http://127.0.0.1:2019", domain: "localhost" };
const apps = Array.from({ length: 12 }, (_, index) => {
  const name = `hf-route-test-${index}`;
  return App.create({
    id: name,
    name,
    repo: "local/test",
    branch: "main",
    dockerfilePath: "Dockerfile",
    containerPort: 3000,
    healthPath: "/",
  });
});

/** Which port each test app's address leads to, straight from Caddy's settings. */
async function routes(): Promise<Record<string, string>> {
  const response = await fetch(`${settings.adminUrl}/config/apps/http/servers/holdfast/routes`, {
    headers: { origin: settings.adminUrl },
  });
  const all = (await response.json()) as any[];
  return Object.fromEntries(
    all
      .filter((route) => route.match?.[0].host[0].startsWith("hf-route-test-"))
      .map((route) => [route.match[0].host[0], route.handle[0].upstreams[0].dial]),
  );
}
const expected = (firstPort: number, of = apps) =>
  Object.fromEntries(
    of.map((app) => [`${app.name}.localhost`, `127.0.0.1:${firstPort + apps.indexOf(app)}`]),
  );

afterAll(async () => {
  const router = new Router(settings);
  for (const app of apps) await router.remove(app);
});

// Caddy looks a route up by its position, so changes that overlap can hit another app's route.
it("never mixes up apps that change their routes at the same moment", async () => {
  const pointAll = (firstPort: number) =>
    apps.map((app, index) => new Router(settings).pointTo(app, `http://127.0.0.1:${firstPort + index}`));

  await Promise.all(pointAll(21_000));
  expect(await routes()).toEqual(expected(21_000));

  const [gone, kept] = [apps.slice(0, 6), apps.slice(6)];
  await Promise.all([
    ...gone.map((app) => new Router(settings).remove(app)),
    ...kept.map((app) =>
      new Router(settings).pointTo(app, `http://127.0.0.1:${22_000 + apps.indexOf(app)}`),
    ),
  ]);
  expect(await routes()).toEqual(expected(22_000, kept));
});

it("says so within a moment when Caddy is not running", async () => {
  const router = new Router({ ...settings, adminUrl: "http://127.0.0.1:1" });
  await expect(router.remove(apps[0]!)).rejects.toThrow("Could not reach Caddy");
});
