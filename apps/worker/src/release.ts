import type { Deployment } from "@holdfast/core";
import type { RunningContainer } from "./containers.ts";
import { createRedactor } from "./redact.ts";

/** The slow, real-world work. Passed in so the order of events can be tested without Docker. */
export interface ReleaseSteps {
  build(onLog: (line: string) => void): Promise<string>;
  start(image: string, onLog: (line: string) => void): Promise<RunningContainer>;
}

export type ReleaseResult =
  | { ok: true; image: string; container: RunningContainer }
  | { ok: false; image?: string; reason: string };

/**
 * Takes a queued deployment as far as a running container. Phase 3 continues from here with
 * health checks and the traffic switch.
 */
export async function release(
  input: {
    deployment: Deployment;
    env: Readonly<Record<string, string>>;
    onLog: (line: string) => void;
    now?: () => Date;
  },
  steps: ReleaseSteps,
): Promise<ReleaseResult> {
  const { deployment, env, onLog, now = () => new Date() } = input;
  const redact = createRedactor(env);
  const log = (line: string) => onLog(redact(line));
  const fail = (error: unknown) => {
    const reason = redact(error instanceof Error ? error.message : String(error));
    deployment.fail({ reason, at: now() });
    return reason;
  };

  deployment.startBuild(now());
  let image: string;
  try {
    image = await steps.build(log);
  } catch (error) {
    return { ok: false, reason: fail(error) };
  }

  deployment.startContainer(now());
  try {
    return { ok: true, image, container: await steps.start(image, log) };
  } catch (error) {
    return { ok: false, image, reason: fail(error) };
  }
}
