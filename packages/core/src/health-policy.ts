export interface HealthCheck {
  readonly at: Date;
  readonly ok: boolean;
}

export type HealthVerdict = "wait" | "pass" | "fail";

export interface HealthPolicy {
  /** How long a new container has to become healthy before it gets any traffic. */
  startupTimeoutMs: number;
  startupSuccessesNeeded: number;
  /** How long a release is watched after it gets traffic. */
  watchDurationMs: number;
  watchFailuresAllowedInARow: number;
}

export const DEFAULT_HEALTH_POLICY: HealthPolicy = {
  startupTimeoutMs: 60_000,
  startupSuccessesNeeded: 2,
  watchDurationMs: 5 * 60_000,
  watchFailuresAllowedInARow: 2,
};

/**
 * Before the switch. Failed checks are expected while the app boots, so only the deadline
 * fails a release here. `now` is needed because a hanging app may produce no checks at all.
 */
export function judgeStartup(
  input: { startedAt: Date; now: Date; checks: readonly HealthCheck[] },
  policy: HealthPolicy = DEFAULT_HEALTH_POLICY,
): HealthVerdict {
  if (countLatest(input.checks, true) >= policy.startupSuccessesNeeded) return "pass";
  if (input.now.getTime() - input.startedAt.getTime() >= policy.startupTimeoutMs) return "fail";
  return "wait";
}

/**
 * After the switch. Passing needs a successful check at or after the end of the watch, not just
 * elapsed time. Otherwise a worker that was down for five minutes would approve a release that
 * nobody had checked.
 */
export function judgeWatch(
  input: { startedAt: Date; checks: readonly HealthCheck[] },
  policy: HealthPolicy = DEFAULT_HEALTH_POLICY,
): HealthVerdict {
  if (countLatest(input.checks, false) > policy.watchFailuresAllowedInARow) return "fail";

  const latest = input.checks.at(-1);
  const watchEndsAt = input.startedAt.getTime() + policy.watchDurationMs;
  return latest?.ok && latest.at.getTime() >= watchEndsAt ? "pass" : "wait";
}

/** How many of the most recent checks in a row had this result. Checks are oldest first. */
function countLatest(checks: readonly HealthCheck[], ok: boolean): number {
  const lastOther = checks.findLastIndex((check) => check.ok !== ok);
  return checks.length - 1 - lastOther;
}
