import { randomInt } from "node:crypto";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import type { App } from "@holdfast/core";
import Docker from "dockerode";

const MEGABYTE = 1024 * 1024;
const MEMORY_LIMIT_MB = 512;

export interface AppContainer {
  /** Reachable from this machine only. Stays the same when the container restarts. */
  url: string;
  running: boolean;
  /** Why it stopped, in words. Only meaningful when it isn't running. */
  exit: string;
}

/**
 * The containers of deployed apps. This is the only code that uses the Docker socket directly.
 * Whoever controls that socket is root on this machine.
 */
export class Containers {
  private readonly docker: Docker;

  constructor(docker = new Docker()) {
    this.docker = docker;
  }

  /**
   * Starts a version. When this fails, a container may be left behind on purpose: its logs
   * explain why. The caller reads them and then calls `remove`.
   */
  async start(input: {
    app: App;
    deploymentId: string;
    image: string;
    env: Readonly<Record<string, string>>;
  }): Promise<string> {
    for (let attempt = 1; ; attempt++) {
      // Chosen here because Docker would pick a new port on every restart, and Caddy would
      // still point at the old one. Linux uses ports from 32768 for outgoing connections.
      const hostPort = randomInt(20_000, 30_000);
      try {
        await this.createAndStart(input, hostPort);
        return `http://127.0.0.1:${hostPort}`;
      } catch (error) {
        const portTaken = /port is already allocated|address already in use/.test(String(error));
        if (!portTaken || attempt === 5) throw error;
        await this.remove(input.app, input.deploymentId);
      }
    }
  }

  private async createAndStart(
    { app, deploymentId, image, env }: Parameters<Containers["start"]>[0],
    hostPort: number,
  ): Promise<void> {
    const port = `${app.containerPort}/tcp`;
    const container = await this.docker.createContainer({
      name: containerName(app, deploymentId),
      Image: image,
      Env: Object.entries({ PORT: String(app.containerPort), ...env }).map(
        ([key, value]) => `${key}=${value}`,
      ),
      Labels: { "holdfast.app": app.id, "holdfast.deployment": deploymentId },
      ExposedPorts: { [port]: {} },
      HostConfig: {
        // Without the address, Docker publishes on every interface and bypasses the firewall.
        PortBindings: { [port]: [{ HostIp: "127.0.0.1", HostPort: String(hostPort) }] },
        // One app must not be able to take down the server or its neighbours.
        Memory: MEMORY_LIMIT_MB * MEGABYTE,
        PidsLimit: 256,
        SecurityOpt: ["no-new-privileges"],
        // Passes stop signals on to the app and cleans up its finished child processes.
        Init: true,
        // Docker keeps container logs forever by default, which slowly fills the disk.
        LogConfig: { Type: "json-file", Config: { "max-size": "10m", "max-file": "3" } },
      },
    });
    await container.start();
  }

  async find(app: App, deploymentId: string): Promise<AppContainer | undefined> {
    const info = await ifExists(this.get(app, deploymentId).inspect());
    if (!info) return undefined;
    const bindings = info.HostConfig.PortBindings as Record<string, { HostPort: string }[]>;
    const { Running, ExitCode, OOMKilled } = info.State;
    return {
      url: `http://127.0.0.1:${bindings[`${app.containerPort}/tcp`]?.[0]?.HostPort}`,
      running: Running,
      exit: OOMKilled
        ? `The app was stopped for using more than ${MEMORY_LIMIT_MB} MB of memory`
        : `The app exited with code ${ExitCode}`,
    };
  }

  /** The last lines the app printed, or none if the container doesn't exist. */
  async readLogs(app: App, deploymentId: string): Promise<string> {
    const output = await ifExists(
      this.get(app, deploymentId).logs({ follow: false, stdout: true, stderr: true, tail: 1000 }),
    );
    return output ? joinLogFrames(output) : "";
  }

  /**
   * Reports what the app prints, line by line, until it stops or the returned function is called.
   * Nice to have while watching a release, so a problem here is ignored.
   */
  followLogs(app: App, deploymentId: string, onLine: (line: string) => void): () => void {
    let stopped = false;
    let source: (NodeJS.ReadableStream & { destroy?: () => void }) | undefined;
    const outputs = [new PassThrough(), new PassThrough()] as const;
    for (const output of outputs) {
      createInterface({ input: output, crlfDelay: Infinity }).on("line", (line) => {
        if (!stopped) onLine(line);
      });
    }
    this.get(app, deploymentId)
      .logs({ follow: true, stdout: true, stderr: true })
      .then((stream) => {
        source = stream;
        if (stopped) return source.destroy?.();
        stream.on("error", () => {});
        stream.once("close", () => outputs.forEach((output) => output.end()));
        // Docker mixes stdout and stderr into one stream. This separates them again.
        this.docker.modem.demuxStream(stream, ...outputs);
      })
      .catch(() => {});
    return () => {
      stopped = true;
      source?.destroy?.();
    };
  }

  /**
   * From now on, Docker restarts the app after a crash or a reboot. This is off while a release
   * is still on trial, because restarts would hide the crash from the health checks.
   */
  async keepRunning(app: App, deploymentId: string): Promise<void> {
    const container = this.get(app, deploymentId);
    await container.update({ RestartPolicy: { Name: "unless-stopped" } });
  }

  async startAgain(app: App, deploymentId: string): Promise<void> {
    await this.get(app, deploymentId).start();
  }

  /** Asks the app to stop, forces it after 10 seconds, then deletes it. Safe to repeat. */
  async remove(app: App, deploymentId: string): Promise<void> {
    const container = this.get(app, deploymentId);
    if (!(await ifExists(container.inspect()))) return;
    try {
      await container.stop({ t: 10 });
    } catch (error) {
      if (!hasStatus(error, 304)) throw error; // 304: it had already stopped
    }
    await container.remove({ force: true, v: true });
  }

  async removeImage(app: App, deploymentId: string): Promise<void> {
    await ifExists(this.docker.getImage(imageName(app, deploymentId)).remove());
  }

  /** Every deployment of this app that still has a container, running or not. */
  async listDeploymentIds(app: App): Promise<string[]> {
    const containers = await this.docker.listContainers({
      all: true,
      filters: { label: [`holdfast.app=${app.id}`] },
    });
    return containers.flatMap((container) => container.Labels["holdfast.deployment"] ?? []);
  }

  private get(app: App, deploymentId: string): Docker.Container {
    return this.docker.getContainer(containerName(app, deploymentId));
  }
}

// Names are worked out from the deployment, so nothing extra has to be stored to find them again.
const containerName = (app: App, deploymentId: string) => `holdfast-${app.name}-${deploymentId}`;
export const imageName = (app: App, deploymentId: string) => `holdfast/${app.name}:${deploymentId}`;

/** Docker sends logs as pieces of stdout and stderr, each after an 8-byte header with its size. */
export function joinLogFrames(output: Buffer): string {
  const pieces: Buffer[] = [];
  for (let start = 0; start + 8 <= output.length; ) {
    const end = start + 8 + output.readUInt32BE(start + 4);
    pieces.push(output.subarray(start + 8, end));
    start = end;
  }
  return Buffer.concat(pieces).toString("utf8");
}

async function ifExists<T>(request: Promise<T>): Promise<T | undefined> {
  try {
    return await request;
  } catch (error) {
    if (hasStatus(error, 404)) return undefined;
    throw error;
  }
}

function hasStatus(error: unknown, status: number): boolean {
  return error instanceof Error && "statusCode" in error && error.statusCode === status;
}
