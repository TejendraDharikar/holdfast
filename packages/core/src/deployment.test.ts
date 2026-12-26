import { describe, expect, it } from "vitest";
import { Deployment } from "./deployment.ts";
import { DEPLOYMENT_STATES, type DeploymentState } from "./deployment-state.ts";
import { DomainError } from "./errors.ts";

const SHA = "a".repeat(40);
const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds));

const queued = () => Deployment.queue({ id: "d2", appId: "app-1", commitSha: SHA, at: at(0) });
const inState = (state: DeploymentState) =>
  Deployment.restore({
    id: "d2",
    appId: "app-1",
    commitSha: SHA,
    history: [{ state, at: at(0) }],
  });

describe("Deployment", () => {
  it("records every step of a successful release", () => {
    const d = queued();
    d.startBuild(at(1));
    d.startContainer(at(2));
    d.startChecks(at(3));
    d.startWatch(at(4));
    d.confirmLive(at(5));
    d.supersede(at(6));

    expect(d.history).toEqual([
      { state: "queued", at: at(0) },
      { state: "building", at: at(1) },
      { state: "starting", at: at(2) },
      { state: "checking", at: at(3) },
      { state: "watching", at: at(4) },
      { state: "live", at: at(5) },
      { state: "superseded", at: at(6) },
    ]);
  });

  it.each(["main", "a1b2c3d", "A".repeat(40), `${SHA}0`])("rejects commit %s", (commitSha) => {
    expect(() => Deployment.queue({ id: "d", appId: "a", commitSha, at: at(0) })).toThrow(
      DomainError,
    );
  });

  describe("fail", () => {
    it.each<[DeploymentState, DeploymentState]>([
      ["building", "build_failed"],
      ["starting", "release_failed"],
      ["checking", "release_failed"],
      ["watching", "rolled_back"],
    ])("from %s, with an older live version, ends as %s", (from, to) => {
      const d = inState(from);
      d.fail({ reason: "it broke", at: at(9), previousLiveId: "d1" });
      expect(d.state).toBe(to);
      expect(d.failureReason).toBe("it broke");
      expect(d.restoredDeploymentId).toBe(to === "rolled_back" ? "d1" : undefined);
    });

    it("is not a rollback when a first release fails while watched", () => {
      const d = inState("watching");
      d.fail({ reason: "it broke", at: at(9) });
      expect(d.state).toBe("release_failed");
      expect(d.restoredDeploymentId).toBeUndefined();
    });

    const cannotFail = DEPLOYMENT_STATES.filter(
      (s) => !["building", "starting", "checking", "watching"].includes(s),
    );
    it.each(cannotFail)("is refused from %s and changes nothing", (state) => {
      const d = inState(state);
      expect(() => d.fail({ reason: "x", at: at(9), previousLiveId: "d1" })).toThrow(DomainError);
      expect(d.state).toBe(state);
      expect(d.history).toHaveLength(1);
      expect(d.restoredDeploymentId).toBeUndefined();
    });

    it("needs a reason", () => {
      expect(() => inState("building").fail({ reason: " ", at: at(9) })).toThrow(DomainError);
    });

    it("cannot roll back to itself", () => {
      expect(() =>
        inState("watching").fail({ reason: "x", at: at(9), previousLiveId: "d2" }),
      ).toThrow(DomainError);
    });
  });

  it("refuses to skip the health checks", () => {
    const d = inState("starting");
    expect(() => d.startWatch(at(1))).toThrow(DomainError);
    expect(d.state).toBe("starting");
  });

  it("survives being stored and restored", () => {
    const original = inState("watching");
    original.fail({ reason: "it broke", at: at(9), previousLiveId: "d1" });
    const copy = Deployment.restore({
      id: original.id,
      appId: original.appId,
      commitSha: original.commitSha,
      history: original.history,
      restoredDeploymentId: original.restoredDeploymentId!,
    });
    expect(copy).toEqual(original);
  });

  it("cannot be restored without a history", () => {
    expect(() =>
      Deployment.restore({ id: "d", appId: "a", commitSha: SHA, history: [] }),
    ).toThrow(DomainError);
  });
});
