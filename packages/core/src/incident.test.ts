import { describe, expect, it } from "vitest";
import { Deployment } from "./deployment.ts";
import { DEPLOYMENT_STATES } from "./deployment-state.ts";
import { DomainError } from "./errors.ts";
import { Incident, MAX_LOG_CHARACTERS } from "./incident.ts";

const SHA = "b".repeat(40);
const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds));

function failedWhileWatching(previousLiveId?: string) {
  const d = Deployment.queue({ id: "d2", appId: "app-1", commitSha: SHA, at: at(0) });
  d.startBuild(at(1));
  d.startContainer(at(2));
  d.startChecks(at(3));
  d.startWatch(at(4));
  d.fail({
    reason: "3 health checks failed in a row",
    at: at(5),
    ...(previousLiveId === undefined ? {} : { previousLiveId }),
  });
  return d;
}

describe("Incident", () => {
  it("stores the commit, logs, reason, timeline and restored version", () => {
    const deployment = failedWhileWatching("d1");
    const incident = Incident.open({ id: "i1", deployment, logs: "boom", at: at(6) });

    expect(incident.props).toEqual({
      id: "i1",
      appId: "app-1",
      deploymentId: "d2",
      commitSha: SHA,
      outcome: "rolled_back",
      reason: "3 health checks failed in a row",
      logs: "boom",
      timeline: deployment.history,
      restoredDeploymentId: "d1",
      openedAt: at(6),
    });
    expect(incident.props.timeline.map((e) => e.state)).toEqual([
      "queued",
      "building",
      "starting",
      "checking",
      "watching",
      "rolled_back",
    ]);
  });

  it("has no restored version when there was none", () => {
    const incident = Incident.open({
      id: "i1",
      deployment: failedWhileWatching(),
      logs: "",
      at: at(6),
    });
    expect(incident.props.outcome).toBe("release_failed");
    expect(incident.props).not.toHaveProperty("restoredDeploymentId");
  });

  it("keeps the end of long logs", () => {
    const logs = `start${"x".repeat(MAX_LOG_CHARACTERS)}crash`;
    const incident = Incident.open({
      id: "i1",
      deployment: failedWhileWatching(),
      logs,
      at: at(6),
    });
    expect(incident.props.logs).toHaveLength(MAX_LOG_CHARACTERS);
    expect(incident.props.logs.endsWith("crash")).toBe(true);
  });

  const noIncident = DEPLOYMENT_STATES.filter((s) => s !== "release_failed" && s !== "rolled_back");
  it.each(noIncident)("is refused for a %s deployment", (state) => {
    const deployment = Deployment.restore({
      id: "d2",
      appId: "app-1",
      commitSha: SHA,
      history: [{ state, at: at(0), reason: "x" }],
    });
    expect(() => Incident.open({ id: "i1", deployment, logs: "", at: at(1) })).toThrow(DomainError);
  });
});
