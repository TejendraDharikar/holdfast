import { join } from "node:path";
import type { App, Deployment } from "@holdfast/core";
import { imageName } from "./containers.ts";
import { runCommand } from "./run-command.ts";
import { withCommitFiles } from "./source.ts";

const BUILD_TIMEOUT_MS = 15 * 60_000;

export interface BuildInput {
  app: App;
  deployment: Deployment;
  repoPath: string;
  onLog: (line: string) => void;
  signal?: AbortSignal | undefined;
}

/**
 * Builds the deployment's commit and returns the image name.
 *
 * This calls the docker command because dockerode defaults to Docker's old builder, which can't
 * build Dockerfiles that use BuildKit features. The app's secrets are never given to the build,
 * because anything used there can end up readable in the image.
 */
export async function buildImage(input: BuildInput): Promise<string> {
  const { app, deployment, repoPath, onLog, signal } = input;
  // One name per deployment, so removing an old image can never remove one still in use.
  const image = imageName(app, deployment.id);

  await withCommitFiles({ repoPath, commitSha: deployment.commitSha, signal }, (directory) =>
    runCommand(
      "docker",
      [
        "build",
        "--progress=plain",
        `--file=${join(directory, app.dockerfilePath)}`,
        `--tag=${image}`,
        `--label=holdfast.app=${app.id}`,
        `--label=holdfast.deployment=${deployment.id}`,
        `--label=holdfast.commit=${deployment.commitSha}`,
        directory,
      ],
      { onLine: onLog, signal, timeoutMs: BUILD_TIMEOUT_MS },
    ),
  );
  return image;
}
