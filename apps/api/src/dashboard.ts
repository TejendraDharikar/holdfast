import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { type App, Deployment, type Incident, isFinished } from "@holdfast/core";
import type { Store } from "@holdfast/db";
import { type Request, type Response, Router } from "express";
import type {
  AppPage,
  AppView,
  DeploymentPage,
  DeploymentView,
  IncidentSummary,
  LogLineView,
  Overview,
} from "./types.ts";

const LINES_PER_READ = 500;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export interface DashboardParts {
  store: Pick<
    Store,
    | "listApps"
    | "findApp"
    | "findLive"
    | "listDeployments"
    | "findDeployment"
    | "listIncidents"
    | "findIncident"
    | "readLogLines"
    | "addQueued"
  >;
  /** Tells the worker there is something to do. Never rejects. */
  wakeWorker(appId: string): Promise<void>;
  appUrl(app: App): string;
  now(): Date;
  log(message: string): void;
  /** How often the live stream looks for something new. */
  streamIntervalMs?: number;
  /** The last lines are saved just after a release ends, so the stream stays open a bit longer. */
  streamLingerMs?: number;
}

/** Everything behind the login. */
export function createDashboard(parts: DashboardParts): Router {
  const { store, now } = parts;
  const router = Router();

  const viewApp = (app: App): AppView => ({
    id: app.id,
    name: app.name,
    repo: app.repo,
    branch: app.branch,
    fromGitHub: isFromGitHub(app),
    url: parts.appUrl(app),
  });

  router.get("/overview", async (_request, response) => {
    const [apps, incidents] = await Promise.all([store.listApps(), store.listIncidents()]);
    const overview: Overview = {
      apps: await Promise.all(
        apps.map(async (app) => {
          const [live, [latest]] = await Promise.all([
            store.findLive(app.id),
            store.listDeployments(app.id, 1),
          ]);
          return {
            ...viewApp(app),
            ...(live ? { live: viewDeployment(live) } : {}),
            ...(latest ? { latest: viewDeployment(latest) } : {}),
          };
        }),
      ),
      incidents: incidents.slice(0, 10).map(summarize),
    };
    response.json(overview);
  });

  router.get("/apps/:id", async (request, response) => {
    const app = await store.findApp(request.params.id);
    if (!app) return notFound(response);
    const [live, deployments, incidents] = await Promise.all([
      store.findLive(app.id),
      store.listDeployments(app.id, 30),
      store.listIncidents(app.id),
    ]);
    const page: AppPage = {
      app: viewApp(app),
      ...(live ? { live: viewDeployment(live) } : {}),
      deployments: deployments.map(viewDeployment),
      incidents: incidents.map(summarize),
    };
    response.json(page);
  });

  /** "Deploy again": the worker releases whatever the branch is on, even if it is live already. */
  router.post("/apps/:id/deployments", async (request, response) => {
    const app = await store.findApp(request.params.id);
    if (!app) return notFound(response);
    if (!isFromGitHub(app)) {
      response.status(409).json({ error: "Deploy this app with pnpm deploy:local" });
      return;
    }
    const [latest] = await store.listDeployments(app.id, 1);
    if (!latest) {
      response.status(409).json({ error: "Nothing was deployed yet. Push a commit first" });
      return;
    }
    if (latest.state === "queued") {
      response.status(202).json({ id: latest.id }); // a second click changes nothing
      return;
    }
    const { id, appId, commitSha } = { ...latest, id: randomUUID() };
    await store.addQueued(Deployment.queue({ id, appId, commitSha, at: now() }));
    await parts.wakeWorker(app.id);
    response.status(202).json({ id });
  });

  router.get("/deployments/:id", async (request, response) => {
    const deployment = await findDeployment(store, request);
    const app = deployment && (await store.findApp(deployment.appId));
    if (!app) return notFound(response);
    const incident = await store.findIncident(deployment.id);
    const page: DeploymentPage = {
      app: viewApp(app),
      deployment: viewDeployment(deployment),
      ...(incident ? { incident: { ...summarize(incident), logs: incident.props.logs } } : {}),
    };
    response.json(page);
  });

  router.get("/deployments/:id/stream", async (request, response) => {
    if (!(await findDeployment(store, request))) return notFound(response);
    await stream(parts, request, response);
  });

  return router;
}

/**
 * Sends new log lines and state changes until the release is over.
 *
 * Each batch carries the position of its last line. After a dropped connection the browser sends
 * that number back by itself, and the stream continues exactly there.
 */
async function stream(parts: DashboardParts, request: Request, response: Response): Promise<void> {
  const { store, log, streamIntervalMs = 500, streamLingerMs = 3000 } = parts;
  const id = String(request.params["id"]);
  const lastSeen = Number(request.get("last-event-id") ?? "");
  let position = request.get("last-event-id") && Number.isInteger(lastSeen) ? lastSeen : -1;
  let knownSteps = 0;
  let quietSince = Date.now();

  const closed = new AbortController();
  response.on("close", () => closed.abort());
  response.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "X-Accel-Buffering": "no",
  });
  // Also shows the browser at once that the connection works.
  response.write("retry: 2000\n\n");
  const keepAlive = setInterval(() => response.write(": still here\n\n"), 15_000);
  const send = (event: string, data: unknown, eventId?: number) =>
    response.write(
      `${eventId === undefined ? "" : `id: ${eventId}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
    );

  try {
    while (!closed.signal.aborted) {
      const deployment = await store.findDeployment(id);
      if (!deployment) break;
      if (deployment.history.length !== knownSteps) {
        knownSteps = deployment.history.length;
        quietSince = Date.now();
        send("deployment", viewDeployment(deployment));
      }

      const lines = await store.readLogLines(id, position, LINES_PER_READ);
      if (lines.length > 0) {
        position = lines.at(-1)!.position;
        quietSince = Date.now();
        const view: LogLineView[] = lines.map((line) => ({ ...line, at: line.at.toISOString() }));
        send("lines", view, position);
      }
      if (lines.length === LINES_PER_READ) continue; // there is probably more

      if (isSettled(deployment) && Date.now() - quietSince >= streamLingerMs) {
        send("end", {});
        break;
      }
      await setTimeout(streamIntervalMs, undefined, { signal: closed.signal });
    }
  } catch (error) {
    // The browser reconnects by itself, so a short database problem only causes a pause.
    if (!closed.signal.aborted) {
      log(`stream: ${error instanceof Error ? error.message.trim() : String(error)}`);
    }
  } finally {
    clearInterval(keepAlive);
    response.end();
  }
}

async function findDeployment(store: DashboardParts["store"], request: Request) {
  const id = String(request.params["id"]);
  return UUID.test(id) ? store.findDeployment(id) : undefined;
}

const isFromGitHub = (app: App) => !app.repo.startsWith("local/");
const isSettled = ({ state }: Deployment) => state === "live" || isFinished(state);

function viewDeployment(deployment: Deployment): DeploymentView {
  const { id, appId, commitSha, state, history, restoredDeploymentId } = deployment;
  return {
    id,
    appId,
    commitSha,
    state,
    settled: isSettled(deployment),
    timeline: history.map((entry) => ({ ...entry, at: entry.at.toISOString() })),
    ...(restoredDeploymentId === undefined ? {} : { restoredDeploymentId }),
  };
}

function summarize({ props }: Incident): IncidentSummary {
  const { logs: _logs, timeline: _timeline, openedAt, ...summary } = props;
  return { ...summary, openedAt: openedAt.toISOString() };
}

function notFound(response: Response): void {
  response.status(404).json({ error: "Not found" });
}
