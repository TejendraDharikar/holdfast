import { randomUUID } from "node:crypto";
import {
  type App,
  type Deployment,
  type HealthCheck,
  type HealthPolicy,
  Incident,
  judgeStartup,
  judgeWatch,
} from "@holdfast/core";
import type { Store } from "@holdfast/db";
import type { Containers } from "./containers.ts";
import type { CheckResult } from "./http-check.ts";
import { createRedactor } from "./redact.ts";
import type { Router } from "./router.ts";

type Env = Readonly<Record<string, string>>;
type Redact = (text: string) => string;

/** Everything slow or outside this process. Tests replace it to run a 5-minute watch instantly. */
export interface ReleaserParts {
  store: Pick<
    Store,
    | "saveDeployment"
    | "saveNewLive"
    | "saveFailure"
    | "findLive"
    | "findInProgress"
    | "findDeployment"
    | "listApps"
  >;
  containers: Pick<Containers, keyof Containers>;
  router: Pick<Router, "pointTo" | "remove">;
  readEnv(app: App): Promise<Env>;
  checkDirectly(app: App, url: string): Promise<CheckResult>;
  /** Through Caddy, so it sees what visitors see. */
  checkAsVisitor(app: App): Promise<CheckResult>;
  now(): Date;
  /** Must reject when the signal is aborted. */
  sleep(ms: number, signal: AbortSignal | undefined): Promise<void>;
  /** `deployment` is missing for messages that are about the app as a whole. */
  say(app: App, message: string, deployment?: Deployment): void;
  policy: HealthPolicy;
  startupIntervalMs: number;
  watchIntervalMs: number;
}

/**
 * Takes a release from a commit to live, or puts the last good version back.
 *
 * Every step is saved before the next one starts, so stopping this at any moment is safe:
 * `recover` works out what was going on. That is also how a normal shutdown works, so the
 * crash path isn't a rare special case.
 */
export class Releaser {
  private readonly parts: ReleaserParts;

  constructor(parts: ReleaserParts) {
    this.parts = parts;
  }

  async release(input: {
    app: App;
    deployment: Deployment;
    buildImage: (onLog: (line: string) => void) => Promise<string>;
    onLog: (line: string) => void;
    signal?: AbortSignal | undefined;
  }): Promise<void> {
    const { app, deployment, buildImage, onLog, signal } = input;
    const { store, containers, now, say } = this.parts;
    const env = await this.parts.readEnv(app);
    const redact = createRedactor(env);

    deployment.startBuild(now());
    await store.saveDeployment(deployment);
    say(app, `building ${deployment.commitSha.slice(0, 7)}`, deployment);
    let image: string;
    try {
      image = await buildImage((line) => onLog(redact(line)));
    } catch (error) {
      return this.fail(app, deployment, messageOf(error), redact);
    }

    deployment.startContainer(now());
    await store.saveDeployment(deployment);
    let url: string;
    try {
      url = await containers.start({ app, deploymentId: deployment.id, image, env });
    } catch (error) {
      return this.fail(app, deployment, messageOf(error), redact);
    }

    deployment.startChecks(now());
    await store.saveDeployment(deployment);
    // Not waited for: it ends when the container is removed or `stopFollowing` is called.
    const stopFollowing = containers.followLogs(app, deployment.id, (line) => onLog(redact(line)));
    try {
      await this.checkAndSwitch(app, deployment, url, redact, signal);
    } finally {
      stopFollowing();
    }
  }

  private async checkAndSwitch(
    app: App,
    deployment: Deployment,
    url: string,
    redact: Redact,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const { store, router, now, say } = this.parts;
    say(app, "started, checking its health", deployment);
    const problem = await this.waitUntilHealthy(app, deployment, url, signal);
    if (problem !== undefined) return this.fail(app, deployment, problem, redact);

    try {
      await router.pointTo(app, url);
    } catch (error) {
      return this.fail(app, deployment, messageOf(error), redact);
    }
    deployment.startWatch(now());
    await store.saveDeployment(deployment);
    const watchSeconds = this.parts.policy.watchDurationMs / 1000;
    say(app, `now gets the traffic, watching for ${watchSeconds}s`, deployment);
    await this.watch(app, deployment, redact, signal);
  }

  /** Run once at startup, before any new release. Finishes whatever the last worker left behind. */
  async recover(signal?: AbortSignal): Promise<void> {
    const apps = await this.parts.store.listApps();
    await Promise.all(
      apps.map(async (app) => {
        try {
          await this.recoverApp(app, signal);
        } catch (error) {
          signal?.throwIfAborted();
          // One damaged app must not stop the others from being recovered.
          this.parts.say(app, `could not be recovered: ${messageOf(error)}`);
        }
      }),
    );
  }

  /** Does nothing much when the app is already in order, so it is safe to repeat. */
  async recoverApp(app: App, signal?: AbortSignal): Promise<void> {
    const { store, containers, router, say } = this.parts;
    const unfinished = await store.findInProgress(app.id);
    const live = await store.findLive(app.id);
    await this.removeLeftovers(app, [unfinished?.id, live?.id]);

    if (unfinished) {
      const redact = await this.redactorFor(app);
      const container = await containers.find(app, unfinished.id);
      if (unfinished.state === "watching" && container?.running) {
        say(app, "continuing the watch after a restart", unfinished);
        // If the last worker stopped halfway through a rollback, this briefly sends traffic to
        // the bad version again, and the watch then rolls it back properly.
        await router.pointTo(app, container.url);
        return this.watch(app, unfinished, redact, signal);
      }
      const reason =
        unfinished.state === "watching"
          ? // Nobody saw it stop, so this must not blame the app: a power cut looks like a crash.
            "The new version was no longer running when Holdfast started again. The server may " +
            `have restarted, or the app stopped by itself. ${container?.exit ?? "Its container is gone"}`
          : `Holdfast stopped while this release was ${unfinished.state}`;
      await this.fail(app, unfinished, reason, redact);
    }

    if (live && !(await this.sendTrafficTo(app, live))) {
      say(app, "the container of the live version is missing, so the app is down");
    }
  }

  private async watch(
    app: App,
    deployment: Deployment,
    redact: Redact,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const problem = await this.findProblemWhileWatching(app, deployment, signal);
    if (problem !== undefined) return this.fail(app, deployment, problem, redact);

    const { store, containers, now, say } = this.parts;
    const previous = await store.findLive(app.id);
    deployment.confirmLive(now());
    previous?.supersede(now());
    await store.saveNewLive(deployment, previous);
    await containers.keepRunning(app, deployment.id);
    say(app, `${deployment.commitSha.slice(0, 7)} is live`, deployment);
    if (previous) await this.discard(app, previous.id);
  }

  /** Returns what went wrong, or undefined when the version is healthy. */
  private async waitUntilHealthy(
    app: App,
    deployment: Deployment,
    url: string,
    signal: AbortSignal | undefined,
  ): Promise<string | undefined> {
    const { containers, checkDirectly, now, sleep, policy, startupIntervalMs } = this.parts;
    const startedAt = enteredAt(deployment, "checking");
    const checks: HealthCheck[] = [];
    for (;;) {
      const container = await containers.find(app, deployment.id);
      if (!container?.running) return container?.exit ?? "The container disappeared";

      const { ok, detail } = await checkDirectly(app, url);
      checks.push({ at: now(), ok });
      const verdict = judgeStartup({ startedAt, now: now(), checks }, policy);
      if (verdict === "pass") return undefined;
      if (verdict === "fail") {
        const seconds = policy.startupTimeoutMs / 1000;
        return `Not healthy within ${seconds} seconds (last check: ${detail})`;
      }
      await sleep(startupIntervalMs, signal);
    }
  }

  /** Returns what went wrong, or undefined when the version survived the watch. */
  private async findProblemWhileWatching(
    app: App,
    deployment: Deployment,
    signal: AbortSignal | undefined,
  ): Promise<string | undefined> {
    const { containers, checkAsVisitor, now, sleep, policy, watchIntervalMs } = this.parts;
    const startedAt = enteredAt(deployment, "watching");
    const checks: HealthCheck[] = [];
    for (;;) {
      const container = await containers.find(app, deployment.id);
      if (!container?.running) return container?.exit ?? "The container disappeared";

      const { ok, detail } = await checkAsVisitor(app);
      checks.push({ at: now(), ok });
      const verdict = judgeWatch({ startedAt, checks }, policy);
      if (verdict === "pass") return undefined;
      if (verdict === "fail") {
        const failures = policy.watchFailuresAllowedInARow + 1;
        return `${failures} health checks failed in a row (last: ${detail})`;
      }
      await sleep(watchIntervalMs, signal);
    }
  }

  /**
   * Puts the last good version back if this one may have had traffic, then records the failure.
   *
   * Traffic comes first: it's what users notice, and a rollback is only recorded once it has
   * happened. If Caddy or the database is down, this throws, the release stays unfinished, and
   * `recover` tries again.
   */
  private async fail(
    app: App,
    deployment: Deployment,
    reason: string,
    redact: Redact,
  ): Promise<void> {
    const { store, containers, router, now, say } = this.parts;
    let previousLiveId: string | undefined;
    let note = "";

    // During "checking" the switch itself may have failed or been cut off, so that counts too.
    if (deployment.state === "checking" || deployment.state === "watching") {
      const live = await store.findLive(app.id);
      if (live && (await this.sendTrafficTo(app, live))) {
        previousLiveId = live.id;
      } else {
        await router.remove(app);
        if (live) note = ". The older version could not be restored: its container is missing";
      }
    }

    const logs = redact(await containers.readLogs(app, deployment.id));
    deployment.fail({
      reason: redact(reason) + note,
      at: now(),
      ...(previousLiveId === undefined ? {} : { previousLiveId }),
    });
    const incident =
      deployment.state === "build_failed"
        ? undefined
        : Incident.open({ id: randomUUID(), deployment, logs, at: now() });
    await store.saveFailure(deployment, incident);
    const outcome = deployment.state.replaceAll("_", " ");
    say(app, `${outcome}: ${deployment.failureReason}`, deployment);
    await this.discard(app, deployment.id);
  }

  /** Returns false when the version has no container any more. */
  private async sendTrafficTo(app: App, live: Deployment): Promise<boolean> {
    const { containers, router } = this.parts;
    const container = await containers.find(app, live.id);
    if (!container) return false;
    if (!container.running) await containers.startAgain(app, live.id);
    await router.pointTo(app, container.url);
    // Repeated here in case the last worker stopped just before doing it.
    await containers.keepRunning(app, live.id);
    return true;
  }

  private async discard(app: App, deploymentId: string): Promise<void> {
    await this.parts.containers.remove(app, deploymentId);
    await this.parts.containers.removeImage(app, deploymentId);
  }

  /** Containers whose release had finished, but that the last worker had no time to remove. */
  private async removeLeftovers(app: App, inUse: readonly (string | undefined)[]): Promise<void> {
    for (const id of await this.parts.containers.listDeploymentIds(app)) {
      // One this database doesn't know belongs to someone else, so it is left alone.
      if (!inUse.includes(id) && (await this.parts.store.findDeployment(id))) {
        await this.discard(app, id);
      }
    }
  }

  /** Without the env file nobody knows what the secrets are, so all the text is withheld. */
  private async redactorFor(app: App): Promise<Redact> {
    try {
      return createRedactor(await this.parts.readEnv(app));
    } catch {
      return () => "[withheld: the app's env file could not be read, so secrets can't be hidden]";
    }
  }
}

function enteredAt(deployment: Deployment, state: "checking" | "watching"): Date {
  const entry = deployment.history.find((candidate) => candidate.state === state);
  if (!entry) throw new Error(`Deployment ${deployment.id} was never ${state}`);
  return entry.at;
}

/** Trimmed because Prisma starts its messages with an empty line. */
export const messageOf = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).trim();
