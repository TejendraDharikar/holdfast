import type { Deployment } from "./deployment.ts";

/**
 * Decides what to do with an app's waiting deployments, given the commit its branch is on now.
 *
 * Only the branch's current commit is worth releasing. GitHub can deliver pushes late or out of
 * order, so "the last one that arrived" might be an older commit.
 */
export function chooseRelease(
  waiting: readonly Deployment[],
  currentCommit: string,
): { release: Deployment | undefined; outdated: Deployment[] } {
  const release = waiting.findLast((deployment) => deployment.commitSha === currentCommit);
  return { release, outdated: waiting.filter((deployment) => deployment !== release) };
}
