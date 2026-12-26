import { Deployment } from "@holdfast/core";
import { describe, expect, it, vi } from "vitest";
import { release, type ReleaseSteps } from "./release.ts";

const container = { id: "c1", url: "http://127.0.0.1:5000" };

function setup(steps: Partial<ReleaseSteps> = {}) {
  const at = new Date(0);
  const deployment = Deployment.queue({ id: "d1", appId: "a", commitSha: "a".repeat(40), at });
  const start = vi.fn(steps.start ?? (async () => container));
  const logs: string[] = [];
  const result = release(
    { deployment, env: { TOKEN: "hunter2!" }, onLog: (line) => logs.push(line), now: () => at },
    { build: steps.build ?? (async () => "image:1"), start },
  );
  return { deployment, start, logs, result };
}

const failing = (message: string) => async () => {
  throw new Error(message);
};

describe("release", () => {
  it("builds, then starts the image it built", async () => {
    const { deployment, start, result } = setup();
    expect(await result).toEqual({ ok: true, image: "image:1", container });
    expect(start).toHaveBeenCalledWith("image:1", expect.any(Function));
    expect(deployment.history.map((e) => e.state)).toEqual(["queued", "building", "starting"]);
  });

  it("starts nothing when the build fails", async () => {
    const { deployment, start, result } = setup({ build: failing("exit code 1") });
    expect(await result).toEqual({ ok: false, reason: "exit code 1" });
    expect(start).not.toHaveBeenCalled();
    expect(deployment.state).toBe("build_failed");
  });

  it("reports the image when the container fails to start, so it can be removed", async () => {
    const { deployment, result } = setup({ start: failing("no such command") });
    expect(await result).toEqual({ ok: false, image: "image:1", reason: "no such command" });
    expect(deployment.state).toBe("release_failed");
  });

  it("hides secrets in build logs and in the failure reason", async () => {
    const { deployment, logs, result } = setup({
      build: async (onLog) => {
        onLog("using hunter2!");
        throw new Error("bad token hunter2!");
      },
    });
    await result;
    expect(logs).toEqual(["using [redacted]"]);
    expect(deployment.failureReason).toBe("bad token [redacted]");
  });
});
