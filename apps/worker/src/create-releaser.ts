import { readFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { parseEnv } from "node:util";
import { type App, DEFAULT_HEALTH_POLICY, type HealthPolicy } from "@holdfast/core";
import type { Store } from "@holdfast/db";
import { Containers } from "./containers.ts";
import { httpCheck } from "./http-check.ts";
import { Releaser, type ReleaserParts } from "./releaser.ts";
import { Router } from "./router.ts";

const PROXY_URL = "http://127.0.0.1:8080";
const ROUTER_SETTINGS = { adminUrl: "http://127.0.0.1:2019", domain: "localhost" };

/** Connects the release logic to the real Docker, Caddy, database and clock. */
export function createReleaser(input: {
  store: Store;
  say: ReleaserParts["say"];
  policy?: Partial<HealthPolicy>;
  watchIntervalMs?: number;
}): Releaser {
  const router = new Router(ROUTER_SETTINGS);
  return new Releaser({
    store: input.store,
    containers: new Containers(),
    router,
    readEnv: async (app) =>
      app.envFile === undefined
        ? {}
        : (parseEnv(await readFile(app.envFile, "utf8")) as Record<string, string>),
    checkDirectly: (app, url) => httpCheck(url + app.healthPath),
    checkAsVisitor: (app) => httpCheck(PROXY_URL + app.healthPath, router.hostname(app)),
    now: () => new Date(),
    sleep: (ms, signal) => setTimeout(ms, undefined, signal ? { signal } : {}),
    say: input.say,
    policy: { ...DEFAULT_HEALTH_POLICY, ...input.policy },
    startupIntervalMs: 1000,
    watchIntervalMs: input.watchIntervalMs ?? 5000,
  });
}

export function publicUrl(app: App): string {
  const url = new URL(PROXY_URL);
  url.hostname = new Router(ROUTER_SETTINGS).hostname(app);
  return url.origin;
}
