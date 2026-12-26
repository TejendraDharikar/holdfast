import { randomUUID } from "node:crypto";
import { type App, chooseRelease, Deployment } from "@holdfast/core";
import type { Store } from "@holdfast/db";
import type { FetchedBranch } from "./fetch-branch.ts";
import { messageOf, type Releaser } from "./releaser.ts";

/** How long a release may wait for GitHub to answer before it is given up. */
const FETCH_PATIENCE_MS = 10 * 60_000;

export interface AppQueueParts {
  store: Pick<
    Store,
    "findApp" | "findLive" | "listQueued" | "addQueued" | "saveDeployment" | "saveFailure"
  >;
  releaser: Pick<Releaser, "recoverApp" | "release">;
  fetchBranch(app: App): Promise<FetchedBranch>;
  buildImage(input: {
    app: App;
    deployment: Deployment;
    repoPath: string;
    onLog: (line: string) => void;
  }): Promise<string>;
  now(): Date;
  say(appId: string, message: string): void;
  /** One line printed by the build or the app. Secrets are already removed. */
  onOutput(deployment: Deployment, line: string): void;
  signal: AbortSignal;
}

/**
 * Works through the waiting deployments of each app. Different apps run side by side, but one app
 * never has two releases at once, and only one image is built at a time: a build can use most of
 * a small server's memory.
 */
export class AppQueue {
  private readonly parts: AppQueueParts;
  private readonly running = new Map<string, Promise<void>>();
  private readonly wokenAgain = new Set<string>();
  private lastBuild: Promise<unknown> = Promise.resolve();

  constructor(parts: AppQueueParts) {
    this.parts = parts;
  }

  /** Looks for work for this app. If it is already busy, it looks again when it is done. */
  wake(appId: string): void {
    if (this.parts.signal.aborted) return;
    if (this.running.has(appId)) {
      this.wokenAgain.add(appId);
      return;
    }
    const run = this.run(appId).finally(() => {
      this.running.delete(appId);
      if (this.wokenAgain.delete(appId)) this.wake(appId);
    });
    this.running.set(appId, run);
  }

  /** Resolves once nothing is running. */
  async idle(): Promise<void> {
    while (this.running.size > 0) await Promise.all(this.running.values());
  }

  /** Never rejects. Whatever fails here is still in the database, and is tried again later. */
  private async run(appId: string): Promise<void> {
    try {
      const app = await this.parts.store.findApp(appId);
      if (!app) return;
      await this.parts.releaser.recoverApp(app, this.parts.signal);
      while (!this.parts.signal.aborted && (await this.releaseNext(appId)));
    } catch (error) {
      if (!this.parts.signal.aborted) this.parts.say(appId, `will try again: ${messageOf(error)}`);
    }
  }

  /** Returns false when nothing is waiting. */
  private async releaseNext(appId: string): Promise<boolean> {
    const { store, releaser, fetchBranch, buildImage, now, signal } = this.parts;
    // Read again each time, because the settings may have changed during the last release.
    const app = await store.findApp(appId);
    if (!app || (await store.listQueued(appId)).length === 0) return false;

    let branch: FetchedBranch;
    try {
      branch = await fetchBranch(app);
    } catch (error) {
      signal.throwIfAborted();
      await this.giveUpIfTooOld(app, error);
      throw error;
    }

    // Listed after fetching, so a push that arrived in the meantime is included.
    const waiting = await store.listQueued(appId);
    const { release, outdated } = chooseRelease(waiting, branch.commitSha);
    for (const deployment of outdated) {
      deployment.supersede(now());
      await store.saveDeployment(deployment);
    }

    let next = release;
    if (!next) {
      const live = await store.findLive(appId);
      if (live?.commitSha === branch.commitSha) return true;
      // The branch is on a commit we haven't been told about yet.
      next = Deployment.queue({
        id: randomUUID(),
        appId,
        commitSha: branch.commitSha,
        at: now(),
      });
      await store.addQueued(next);
    }

    const deployment = next;
    await releaser.release({
      app,
      deployment,
      buildImage: (onLog) =>
        this.oneBuildAtATime(() =>
          buildImage({ app, deployment, repoPath: branch.repoPath, onLog }),
        ),
      onLog: (line) => this.parts.onOutput(deployment, line),
      signal,
    });
    return true;
  }

  /** A repo that was deleted or made private would otherwise be retried forever. */
  private async giveUpIfTooOld(app: App, error: unknown): Promise<void> {
    const { store, now, say } = this.parts;
    for (const deployment of await store.listQueued(app.id)) {
      const waitedMs = now().getTime() - deployment.history[0]!.at.getTime();
      if (waitedMs < FETCH_PATIENCE_MS) continue;
      deployment.startBuild(now());
      deployment.fail({ reason: messageOf(error), at: now() });
      await store.saveFailure(deployment, undefined);
      say(app.id, `gave up on ${deployment.commitSha.slice(0, 7)}`);
    }
  }

  private oneBuildAtATime<T>(build: () => Promise<T>): Promise<T> {
    const result = this.lastBuild.then(() => {
      this.parts.signal.throwIfAborted();
      return build();
    });
    this.lastBuild = result.catch(() => {});
    return result;
  }
}
