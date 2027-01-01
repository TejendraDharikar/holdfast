import {
  App,
  Deployment,
  type HistoryEntry,
  Incident,
} from "@holdfast/core";
import { PrismaPg } from "@prisma/adapter-pg";
import { type Prisma, PrismaClient } from "./generated/client.ts";
import { WORKER_LOCK_ID } from "./worker-lock.ts";

const IN_PROGRESS = ["building", "starting", "checking", "watching"] as const;
const withEvents = { events: { orderBy: { position: "asc" } } } as const;
type DeploymentRow = Prisma.DeploymentGetPayload<{ include: typeof withEvents }>;

export interface LogLine {
  position: number;
  /** "step" is something Holdfast did. "output" was printed by the build or the app. */
  kind: "step" | "output";
  text: string;
  at: Date;
}

export interface StoreMetrics {
  /** Whether a worker holds the lock right now. A crashed one loses it, so this can't go stale. */
  workerRunning: boolean;
  /** How many releases ever ended this way. */
  releases: { appId: string; result: string; count: number }[];
  /** For the newest release that got traffic: how long after the push that was. */
  lastRelease: { appId: string; seconds: number }[];
  /** When the oldest release that is still waiting or unfinished was queued. */
  unfinished: { appId: string; since: Date }[];
}

/** Everything Holdfast remembers. Each method is one all-or-nothing change. */
export class Store {
  private readonly prisma: PrismaClient;

  constructor(databaseUrl: string) {
    this.prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: databaseUrl }),
    });
  }

  async close(): Promise<void> {
    await this.prisma.$disconnect();
  }

  async saveApp(app: App): Promise<void> {
    const { id } = app;
    const data = {
      name: app.name,
      repo: app.repo,
      branch: app.branch,
      dockerfilePath: app.dockerfilePath,
      containerPort: app.containerPort,
      healthPath: app.healthPath,
      envFile: app.envFile ?? null,
    };
    await this.prisma.app.upsert({ where: { id }, create: { id, ...data }, update: data });
  }

  async listApps(): Promise<App[]> {
    const rows = await this.prisma.app.findMany({ orderBy: { name: "asc" } });
    return rows.map(toApp);
  }

  async findApp(id: string): Promise<App | undefined> {
    const row = await this.prisma.app.findUnique({ where: { id } });
    return row ? toApp(row) : undefined;
  }

  /** Returns false, and changes nothing, when a deployment with this ID already exists. */
  async addQueued(deployment: Deployment): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const { id, appId, commitSha, state } = deployment;
      const { count } = await tx.deployment.createMany({
        data: { id, appId, commitSha, state, queuedAt: deployment.history[0]!.at },
        skipDuplicates: true,
      });
      if (count === 0) return false;
      await write(tx, deployment);
      return true;
    });
  }

  /** Oldest first. */
  async listQueued(appId: string): Promise<Deployment[]> {
    const rows = await this.prisma.deployment.findMany({
      where: { appId, state: "queued" },
      orderBy: { queuedAt: "asc" },
      include: withEvents,
    });
    return rows.map(toDeployment);
  }

  /** Newest first. */
  async listDeployments(appId: string, limit: number): Promise<Deployment[]> {
    const rows = await this.prisma.deployment.findMany({
      where: { appId },
      orderBy: { queuedAt: "desc" },
      take: limit,
      include: withEvents,
    });
    return rows.map(toDeployment);
  }

  async addLogLines(deploymentId: string, lines: readonly LogLine[]): Promise<void> {
    await this.prisma.logLine.createMany({
      data: lines.map((line) => ({ ...line, deploymentId, text: withoutNulls(line.text) })),
      skipDuplicates: true,
    });
  }

  /** The lines after `position`, in order. Use -1 to start at the beginning. */
  async readLogLines(deploymentId: string, position: number, limit: number): Promise<LogLine[]> {
    return this.prisma.logLine.findMany({
      where: { deploymentId, position: { gt: position } },
      orderBy: { position: "asc" },
      take: limit,
      select: { position: true, kind: true, text: true, at: true },
    });
  }

  /** The position of the last stored line, or -1 when there are none. */
  async lastLogPosition(deploymentId: string): Promise<number> {
    const { _max } = await this.prisma.logLine.aggregate({
      where: { deploymentId },
      _max: { position: true },
    });
    return _max.position ?? -1;
  }

  /** Apps with a deployment that is waiting or unfinished. */
  async listAppIdsWithWork(): Promise<string[]> {
    const rows = await this.prisma.deployment.findMany({
      where: { state: { in: ["queued", ...IN_PROGRESS] } },
      select: { appId: true },
      distinct: ["appId"],
    });
    return rows.map((row) => row.appId);
  }

  async saveDeployment(deployment: Deployment): Promise<void> {
    await this.prisma.$transaction((tx) => write(tx, deployment));
  }

  /** Makes `next` the live version. There is never a moment with two live versions, or none. */
  async saveNewLive(next: Deployment, previous: Deployment | undefined): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      if (previous) await write(tx, previous); // first, or the "one live" rule refuses `next`
      await write(tx, next);
    });
  }

  /** A failure and its incident are saved together, so neither can exist without the other. */
  async saveFailure(deployment: Deployment, incident: Incident | undefined): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await write(tx, deployment);
      if (!incident) return;
      const { timeline, logs, reason, ...data } = incident.props;
      await tx.incident.create({
        data: {
          ...data,
          reason: withoutNulls(reason),
          logs: withoutNulls(logs),
          timeline: timeline.map((entry) => ({ ...entry, at: entry.at.toISOString() })),
        },
      });
    });
  }

  async findDeployment(id: string): Promise<Deployment | undefined> {
    const row = await this.prisma.deployment.findUnique({ where: { id }, include: withEvents });
    return row ? toDeployment(row) : undefined;
  }

  async findLive(appId: string): Promise<Deployment | undefined> {
    const row = await this.prisma.deployment.findFirst({
      where: { appId, state: "live" },
      include: withEvents,
    });
    return row ? toDeployment(row) : undefined;
  }

  async findInProgress(appId: string): Promise<Deployment | undefined> {
    const row = await this.prisma.deployment.findFirst({
      where: { appId, state: { in: [...IN_PROGRESS] } },
      include: withEvents,
    });
    return row ? toDeployment(row) : undefined;
  }

  /** Newest first. Without an app, this covers all of them. */
  async listIncidents(appId?: string, limit = 50): Promise<Incident[]> {
    const rows = await this.prisma.incident.findMany({
      ...(appId === undefined ? {} : { where: { appId } }),
      orderBy: { openedAt: "desc" },
      take: limit,
    });
    return rows.map(toIncident);
  }

  async readMetrics(): Promise<StoreMetrics> {
    const [worker, releases, lastRelease, unfinished] = await Promise.all([
      this.prisma.$queryRaw<{ running: boolean }[]>`
        SELECT EXISTS (
          SELECT FROM pg_locks
          WHERE locktype = 'advisory' AND granted AND classid = 0 AND objid = ${WORKER_LOCK_ID}
            AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
        ) AS running`,
      // Counted from the events, because a "live" deployment later becomes "superseded".
      this.prisma.$queryRaw<StoreMetrics["releases"]>`
        SELECT d."appId", e."state"::text AS result, count(*)::int AS count
        FROM "DeploymentEvent" e JOIN "Deployment" d ON d."id" = e."deploymentId"
        WHERE e."state" IN ('live', 'build_failed', 'release_failed', 'rolled_back')
        GROUP BY 1, 2`,
      this.prisma.$queryRaw<StoreMetrics["lastRelease"]>`
        SELECT DISTINCT ON (d."appId") d."appId",
          extract(epoch FROM e."at" - d."queuedAt")::float8 AS seconds
        FROM "DeploymentEvent" e JOIN "Deployment" d ON d."id" = e."deploymentId"
        WHERE e."state" = 'watching'
        ORDER BY d."appId", e."at" DESC`,
      this.prisma.deployment.groupBy({
        by: ["appId"],
        where: { state: { in: ["queued", ...IN_PROGRESS] } },
        _min: { queuedAt: true },
      }),
    ]);
    return {
      workerRunning: worker[0]?.running ?? false,
      releases,
      lastRelease,
      unfinished: unfinished.map(({ appId, _min }) => ({ appId, since: _min.queuedAt! })),
    };
  }

  async findIncident(deploymentId: string): Promise<Incident | undefined> {
    const row = await this.prisma.incident.findUnique({ where: { deploymentId } });
    return row ? toIncident(row) : undefined;
  }
}

async function write(tx: Prisma.TransactionClient, deployment: Deployment): Promise<void> {
  const { id, appId, commitSha, state } = deployment;
  const restoredDeploymentId = deployment.restoredDeploymentId ?? null;
  await tx.deployment.upsert({
    where: { id },
    create: {
      id,
      appId,
      commitSha,
      state,
      restoredDeploymentId,
      queuedAt: deployment.history[0]!.at,
    },
    update: { state, restoredDeploymentId },
  });
  // History is only ever added to, so entries that are already stored are skipped.
  await tx.deploymentEvent.createMany({
    data: deployment.history.map((entry, position) => ({
      deploymentId: id,
      position,
      state: entry.state,
      at: entry.at,
      reason: entry.reason === undefined ? null : withoutNulls(entry.reason),
    })),
    skipDuplicates: true,
  });
}

function toApp({ envFile, ...row }: Prisma.AppGetPayload<object>): App {
  return App.create(envFile === null ? row : { ...row, envFile });
}

function toDeployment(row: DeploymentRow): Deployment {
  return Deployment.restore({
    id: row.id,
    appId: row.appId,
    commitSha: row.commitSha,
    history: row.events.map(({ state, at, reason }) =>
      reason === null ? { state, at } : { state, at, reason },
    ),
    ...(row.restoredDeploymentId === null
      ? {}
      : { restoredDeploymentId: row.restoredDeploymentId }),
  });
}

function toIncident(row: Prisma.IncidentGetPayload<object>): Incident {
  const { restoredDeploymentId, timeline, ...rest } = row;
  return Incident.restore({
    ...rest,
    timeline: toTimeline(timeline),
    ...(restoredDeploymentId === null ? {} : { restoredDeploymentId }),
  });
}

function toTimeline(json: Prisma.JsonValue): HistoryEntry[] {
  const entries = json as unknown as (Omit<HistoryEntry, "at"> & { at: string })[];
  return entries.map((entry) => ({ ...entry, at: new Date(entry.at) }));
}

/** PostgreSQL text can't hold the NUL character, and a crashing app may well print one. */
function withoutNulls(text: string): string {
  return text.replaceAll("\0", "");
}
