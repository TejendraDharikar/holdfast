import { assertTransition, type DeploymentState } from "./deployment-state.ts";
import { DomainError } from "./errors.ts";

export interface HistoryEntry {
  readonly state: DeploymentState;
  readonly at: Date;
  readonly reason?: string;
}

export interface DeploymentSnapshot {
  id: string;
  appId: string;
  commitSha: string;
  history: readonly HistoryEntry[];
  restoredDeploymentId?: string;
}

/**
 * One attempt to release one commit.
 *
 * The state is the last history entry instead of a separate field, so the two can never disagree.
 */
export class Deployment {
  readonly id: string;
  readonly appId: string;
  readonly commitSha: string;
  private _history: readonly HistoryEntry[];
  private _restoredDeploymentId: string | undefined;

  private constructor(snapshot: DeploymentSnapshot) {
    this.id = snapshot.id;
    this.appId = snapshot.appId;
    this.commitSha = snapshot.commitSha;
    this._history = [...snapshot.history];
    this._restoredDeploymentId = snapshot.restoredDeploymentId;
  }

  static queue(props: { id: string; appId: string; commitSha: string; at: Date }): Deployment {
    // A full SHA always means the same code. A branch name or short SHA might not.
    if (!/^[0-9a-f]{40}$/.test(props.commitSha)) {
      throw new DomainError("Commit must be a full 40-character SHA");
    }
    return new Deployment({
      id: props.id,
      appId: props.appId,
      commitSha: props.commitSha,
      history: [{ state: "queued", at: props.at }],
    });
  }

  /** Rebuilds a deployment from storage. */
  static restore(snapshot: DeploymentSnapshot): Deployment {
    if (snapshot.history.length === 0) {
      throw new DomainError("A stored deployment must have a history");
    }
    return new Deployment(snapshot);
  }

  get state(): DeploymentState {
    // Both factories guarantee at least one entry.
    return this._history.at(-1)!.state;
  }

  get history(): readonly HistoryEntry[] {
    return this._history;
  }

  /** The version that took traffic back, when this one was rolled back. */
  get restoredDeploymentId(): string | undefined {
    return this._restoredDeploymentId;
  }

  get failureReason(): string | undefined {
    return this._history.at(-1)!.reason;
  }

  startBuild(at: Date): void {
    this.moveTo("building", at);
  }

  startContainer(at: Date): void {
    this.moveTo("starting", at);
  }

  startChecks(at: Date): void {
    this.moveTo("checking", at);
  }

  /** Call once traffic points at this version. */
  startWatch(at: Date): void {
    this.moveTo("watching", at);
  }

  confirmLive(at: Date): void {
    this.moveTo("live", at);
  }

  supersede(at: Date): void {
    this.moveTo("superseded", at);
  }

  /**
   * Ends the deployment as a failure. The caller says what went wrong, and the current state
   * decides which kind of failure it was.
   *
   * While watching, return traffic to `previousLiveId` first and then call this, so that
   * "rolled_back" is only ever recorded after it has happened.
   */
  fail(props: { reason: string; at: Date; previousLiveId?: string }): void {
    if (!props.reason.trim()) throw new DomainError("A failure needs a reason");
    if (props.previousLiveId === this.id) {
      throw new DomainError("A deployment cannot be rolled back to itself");
    }

    if (this.state === "building") {
      this.moveTo("build_failed", props.at, props.reason);
    } else if (this.state === "watching" && props.previousLiveId !== undefined) {
      this.moveTo("rolled_back", props.at, props.reason);
      this._restoredDeploymentId = props.previousLiveId;
    } else {
      this.moveTo("release_failed", props.at, props.reason);
    }
  }

  private moveTo(state: DeploymentState, at: Date, reason?: string): void {
    assertTransition(this.state, state);
    this._history = [...this._history, reason === undefined ? { state, at } : { state, at, reason }];
  }
}
