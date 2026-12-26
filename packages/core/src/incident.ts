import type { Deployment, HistoryEntry } from "./deployment.ts";
import { DomainError } from "./errors.ts";

/** Incidents live in the database, so a very noisy container must not create a huge row. */
export const MAX_LOG_CHARACTERS = 50_000;

export interface IncidentProps {
  id: string;
  appId: string;
  deploymentId: string;
  commitSha: string;
  outcome: "release_failed" | "rolled_back";
  reason: string;
  logs: string;
  timeline: readonly HistoryEntry[];
  restoredDeploymentId?: string;
  openedAt: Date;
}

/** A record of a failed release. It copies what it needs, so it still makes sense on its own later. */
export class Incident {
  readonly props: Readonly<IncidentProps>;

  private constructor(props: IncidentProps) {
    this.props = props;
  }

  /** Failed builds are refused: the new version never started, so users were not affected. */
  static open(input: { id: string; deployment: Deployment; logs: string; at: Date }): Incident {
    const { deployment } = input;
    const { state, failureReason, restoredDeploymentId } = deployment;
    if ((state !== "release_failed" && state !== "rolled_back") || failureReason === undefined) {
      throw new DomainError(`A ${state} deployment does not open an incident`);
    }
    return new Incident({
      id: input.id,
      appId: deployment.appId,
      deploymentId: deployment.id,
      commitSha: deployment.commitSha,
      outcome: state,
      reason: failureReason,
      // The end of the log is where the crash is.
      logs: input.logs.slice(-MAX_LOG_CHARACTERS),
      timeline: [...deployment.history],
      ...(restoredDeploymentId === undefined ? {} : { restoredDeploymentId }),
      openedAt: input.at,
    });
  }

  /** Rebuilds an incident from storage. */
  static restore(props: IncidentProps): Incident {
    return new Incident(props);
  }
}
