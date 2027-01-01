import { createHash } from "node:crypto";
import { Deployment } from "@holdfast/core";
import type { WorkNotifier } from "@holdfast/queue";
import express, { type ErrorRequestHandler, type Express, type RequestHandler } from "express";
import { z } from "zod";
import { createDashboard, type DashboardParts } from "./dashboard.ts";
import { createMonitoring, type MonitoringParts } from "./monitoring.ts";
import { requireOwnPage, Sessions } from "./session.ts";
import { isSignedBy, looksLikeSignature } from "./signature.ts";

const Push = z.object({
  ref: z.string(),
  after: z.string().regex(/^[0-9a-f]{40}$/),
  deleted: z.boolean().default(false),
  repository: z.object({ full_name: z.string() }),
});

export interface ApiParts {
  store: DashboardParts["store"] & MonitoringParts["store"];
  notifier: Pick<WorkNotifier, "notify">;
  webhookSecret: string;
  dashboardPassword: string;
  appUrl: DashboardParts["appUrl"];
  now(): Date;
  log(message: string): void;
}

export function createApi(parts: ApiParts): Express {
  const { store, notifier, webhookSecret, dashboardPassword, appUrl, now, log } = parts;
  const api = express();
  api.disable("x-powered-by");

  api.get("/healthz", (_request, response) => {
    response.json({ ok: true });
  });

  // Caddy asks this before it requests a certificate. Otherwise anyone could point thousands of
  // made-up addresses at the server and use up Let's Encrypt's weekly limit. It isn't reachable
  // from the internet, because Caddy only passes on the webhook path and the dashboard.
  api.get("/internal/certificate", async (request, response) => {
    const allowed = (await store.listApps()).map((app) => new URL(appUrl(app)).hostname);
    response.status(allowed.includes(String(request.query["domain"])) ? 200 : 404).end();
  });

  // For Prometheus. Not reachable from the internet either, for the same reason.
  api.use(createMonitoring({ store, appUrl }));

  const wakeWorker = async (appId: string) => {
    try {
      await notifier.notify(appId);
    } catch {
      // The deployment is saved, and the worker also looks for work every minute.
      log(`${appId}: could not reach Redis, the worker will notice later`);
    }
  };

  const sessions = new Sessions({ password: dashboardPassword, secret: webhookSecret, now });
  api.use("/api", requireOwnPage);
  api.post("/api/session", express.json({ limit: "1kb" }), sessions.signIn);
  api.delete("/api/session", sessions.signOut);
  api.use("/api", sessions.require, createDashboard({ store, wakeWorker, appUrl, now, log }));

  // Refused before reading the body, so strangers can't make the API hold megabytes in memory.
  const requireSignature: RequestHandler = (request, response, next) => {
    if (looksLikeSignature(request.get("x-hub-signature-256"))) next();
    else response.status(401).json({ error: "Missing or malformed signature" });
  };

  api.post(
    "/webhooks/github",
    requireSignature,
    express.raw({ type: () => true, limit: "25mb" }), // GitHub's own limit
    async (request, response) => {
      const body: unknown = request.body;
      const signature = request.get("x-hub-signature-256") ?? "";
      if (!Buffer.isBuffer(body) || !isSignedBy(webhookSecret, body, signature)) {
        response.status(401).json({ error: "Wrong signature" });
        return;
      }

      const event = request.get("x-github-event");
      if (event !== "push") {
        response.json({ ignored: `${event} event` });
        return;
      }
      const delivery = request.get("x-github-delivery");
      const push = Push.safeParse(parseJson(body));
      if (!push.success || !delivery) {
        response.status(400).json({ error: "Not a valid push. Use the application/json type" });
        return;
      }

      const { ref, after, deleted, repository } = push.data;
      const apps = deleted
        ? []
        : (await store.listApps()).filter(
            (app) =>
              app.repo.toLowerCase() === repository.full_name.toLowerCase() &&
              ref === `refs/heads/${app.branch}`,
          );
      const queued: string[] = [];
      for (const app of apps) {
        const deployment = Deployment.queue({
          id: idFor(delivery, app.id),
          appId: app.id,
          commitSha: after,
          at: now(),
        });
        const isNew = await store.addQueued(deployment);
        if (isNew) queued.push(deployment.id);
        log(`${app.id}: ${isNew ? "queued" : "already have"} ${after.slice(0, 7)}`);
        await wakeWorker(app.id);
      }
      response.status(202).json({ queued });
    },
  );

  api.use((_request, response) => {
    response.status(404).json({ error: "Not found" });
  });
  const onError: ErrorRequestHandler = (error, _request, response, next) => {
    if (response.headersSent) return next(error);
    const status = Number(error?.status);
    if (status >= 400 && status < 500) {
      response.status(status).json({ error: "Bad request" });
      return;
    }
    log(`error: ${error instanceof Error ? error.message.trim() : String(error)}`);
    response.status(500).json({ error: "Something went wrong" });
  };
  api.use(onError);
  return api;
}

function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    return undefined;
  }
}

/** The same delivery always gives the same ID, so GitHub's "Redeliver" can't deploy it twice. */
function idFor(delivery: string, appId: string): string {
  const hash = createHash("sha256").update(JSON.stringify([delivery, appId])).digest("hex");
  // Version 8 is the kind of UUID meant for custom schemes like this one.
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    `8${hash.slice(13, 16)}`,
    `8${hash.slice(17, 20)}`,
    hash.slice(20, 32),
  ].join("-");
}
