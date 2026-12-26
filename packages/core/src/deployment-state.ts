import { DomainError } from "./errors.ts";

export const DEPLOYMENT_STATES = [
  "queued",
  "building",
  "starting",
  "checking",
  /** Receiving traffic, but not trusted yet. The previous version is still running. */
  "watching",
  /** Survived the watch. This is the version a failed release falls back to. */
  "live",
  "superseded",
  "build_failed",
  /** Failed before the switch, or after it with no older version to restore. */
  "release_failed",
  /** Failed after the switch, and traffic went back to the previous version. */
  "rolled_back",
] as const;

export type DeploymentState = (typeof DEPLOYMENT_STATES)[number];

const TRANSITIONS: Record<DeploymentState, readonly DeploymentState[]> = {
  queued: ["building", "superseded"],
  building: ["starting", "build_failed"],
  starting: ["checking", "release_failed"],
  checking: ["watching", "release_failed"],
  watching: ["live", "rolled_back", "release_failed"],
  live: ["superseded"],
  superseded: [],
  build_failed: [],
  release_failed: [],
  rolled_back: [],
};

export function canTransition(from: DeploymentState, to: DeploymentState): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: DeploymentState, to: DeploymentState): void {
  if (!canTransition(from, to)) {
    throw new DomainError(`A deployment cannot go from ${from} to ${to}`);
  }
}

export function isFinished(state: DeploymentState): boolean {
  return TRANSITIONS[state].length === 0;
}
