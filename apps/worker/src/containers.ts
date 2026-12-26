import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import type { App, Deployment } from "@holdfast/core";
import Docker from "dockerode";

const MEGABYTE = 1024 * 1024;

export interface RunningContainer {
  id: string;
  /** Reachable from this machine only. */
  url: string;
}

/** The only code that talks to the Docker socket. Whoever controls that socket is root here. */
export class Containers {
  private readonly docker: Docker;

  constructor(docker = new Docker()) {
    this.docker = docker;
  }

  async start(input: {
    app: App;
    deployment: Deployment;
    image: string;
    env: Readonly<Record<string, string>>;
    /** Only used when the app dies at once, because its container is then deleted here. */
    onLog: (line: string) => void;
  }): Promise<RunningContainer> {
    const { app, deployment, image } = input;
    const port = `${app.containerPort}/tcp`;
    const env = { PORT: String(app.containerPort), ...input.env };

    const container = await this.docker.createContainer({
      name: `holdfast-${app.name}-${deployment.id}`,
      Image: image,
      Env: Object.entries(env).map(([key, value]) => `${key}=${value}`),
      Labels: { "holdfast.app": app.id, "holdfast.deployment": deployment.id },
      ExposedPorts: { [port]: {} },
      HostConfig: {
        // Without the address, Docker publishes on every interface and bypasses the firewall.
        // An empty port lets Docker pick a free one, so old and new versions can run together.
        PortBindings: { [port]: [{ HostIp: "127.0.0.1", HostPort: "" }] },
        // One app must not be able to take down the server or its neighbours.
        Memory: 512 * MEGABYTE,
        PidsLimit: 256,
        SecurityOpt: ["no-new-privileges"],
        // Passes stop signals on to the app and cleans up its finished child processes.
        Init: true,
        // Docker keeps container logs forever by default, which slowly fills the disk.
        LogConfig: { Type: "json-file", Config: { "max-size": "10m", "max-file": "3" } },
      },
    });

    try {
      await container.start();
      const { NetworkSettings } = await container.inspect();
      const hostPort = NetworkSettings.Ports[port]?.[0]?.HostPort;
      if (!hostPort) {
        await this.followLogs(container.id, input.onLog);
        const code = await this.waitForExit(container.id);
        throw new Error(`The app exited with code ${code} as soon as it started`);
      }
      return { id: container.id, url: `http://127.0.0.1:${hostPort}` };
    } catch (error) {
      await container.remove({ force: true, v: true });
      throw error;
    }
  }

  /** Reports every log line, from the first one, until the container stops. */
  async followLogs(id: string, onLine: (line: string) => void): Promise<void> {
    const stream = await this.docker
      .getContainer(id)
      .logs({ follow: true, stdout: true, stderr: true });

    const outputs = [new PassThrough(), new PassThrough()] as const;
    const finished = outputs.map(
      (output) =>
        new Promise<void>((resolve) => {
          createInterface({ input: output, crlfDelay: Infinity })
            .on("line", onLine)
            .on("close", resolve);
        }),
    );
    // Docker mixes stdout and stderr into one stream, with a small header before each piece.
    this.docker.modem.demuxStream(stream, ...outputs);
    stream.once("close", () => outputs.forEach((output) => output.end()));
    await Promise.all(finished);
  }

  async waitForExit(id: string): Promise<number> {
    const { StatusCode } = await this.docker.getContainer(id).wait();
    return StatusCode;
  }

  /** Asks the app to stop, forces it after 10 seconds, then deletes the container. */
  async remove(id: string): Promise<void> {
    const container = this.docker.getContainer(id);
    try {
      await container.stop({ t: 10 });
    } catch (error) {
      if (!hasStatus(error, 304)) throw error; // 304: it had already stopped
    }
    await container.remove({ force: true, v: true });
  }

  async removeImage(image: string): Promise<void> {
    await this.docker.getImage(image).remove();
  }
}

function hasStatus(error: unknown, status: number): boolean {
  return error instanceof Error && "statusCode" in error && error.statusCode === status;
}
