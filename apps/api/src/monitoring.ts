import type { Store } from "@holdfast/db";
import { Router } from "express";
import { Counter, Gauge, Registry } from "@prometheus-io/client";

export interface MonitoringParts {
  store: Pick<Store, "readMetrics" | "listApps" | "findLive">;
  appUrl(app: { name: string }): string;
}

const RESULTS = ["live", "build_failed", "release_failed", "rolled_back"];

/** What Prometheus reads. Everything comes from the database, so a restart loses no counts. */
export function createMonitoring({ store, appUrl }: MonitoringParts): Router {
  const router = Router();

  router.get("/metrics", async (_request, response) => {
    const [apps, metrics] = await Promise.all([store.listApps(), store.readMetrics()]);
    const registry = new Registry();
    const registers = [registry];

    new Gauge({
      name: "holdfast_worker_up",
      help: "1 while a worker is running",
      registers,
    }).set(metrics.workerRunning ? 1 : 0);

    const releases = new Counter({
      name: "holdfast_releases_total",
      help: "Releases by how they ended",
      labelNames: ["app", "result"],
      registers,
    });
    // Zeros matter: Prometheus can't see an increase from "nothing" to 1.
    for (const app of apps) for (const result of RESULTS) releases.inc({ app: app.id, result }, 0);
    for (const { appId, result, count } of metrics.releases) {
      releases.inc({ app: appId, result }, count);
    }

    const duration = new Gauge({
      name: "holdfast_last_release_duration_seconds",
      help: "Time from push to first visitors, for the newest release that got traffic",
      labelNames: ["app"],
      registers,
    });
    for (const { appId, seconds } of metrics.lastRelease) duration.set({ app: appId }, seconds);

    const unfinished = new Gauge({
      name: "holdfast_unfinished_release_queued_timestamp_seconds",
      help: "When the oldest unfinished release was queued. Missing when there is none",
      labelNames: ["app"],
      registers,
    });
    for (const { appId, since } of metrics.unfinished) {
      unfinished.set({ app: appId }, since.getTime() / 1000);
    }
    response.type(registry.contentType).send(await registry.metrics());
  });

  /**
   * Tells Prometheus which apps to check, so a new app is monitored without editing its settings.
   * Apps without a live version are left out: they aren't down, they were never up.
   */
  router.get("/internal/probes", async (_request, response) => {
    const apps = await store.listApps();
    const live = await Promise.all(apps.map((app) => store.findLive(app.id)));
    response.json(
      apps
        .filter((_app, index) => live[index])
        .map((app) => ({
          targets: [new URL(appUrl(app)).hostname],
          labels: { app: app.id, __health_path: app.healthPath },
        })),
    );
  });
  return router;
}
