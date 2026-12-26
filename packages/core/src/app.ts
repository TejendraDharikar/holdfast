import { DomainError } from "./errors.ts";

export interface AppProps {
  id: string;
  /** Used in container names and hostnames, so it must be a valid DNS label. */
  name: string;
  /** GitHub "owner/name". */
  repo: string;
  branch: string;
  dockerfilePath: string;
  containerPort: number;
  healthPath: string;
  /** Where the app's environment variables are on this server. Only the path is stored. */
  envFile?: string;
}

/**
 * These values later reach git, Docker and an HTTP client, so they are checked once here
 * instead of in every place that uses them.
 */
export class App {
  readonly id: string;
  readonly name: string;
  readonly repo: string;
  readonly branch: string;
  readonly dockerfilePath: string;
  readonly containerPort: number;
  readonly healthPath: string;
  readonly envFile: string | undefined;

  private constructor(props: AppProps) {
    this.id = props.id;
    this.name = props.name;
    this.repo = props.repo;
    this.branch = props.branch;
    this.dockerfilePath = props.dockerfilePath;
    this.containerPort = props.containerPort;
    this.healthPath = props.healthPath;
    this.envFile = props.envFile;
  }

  static create(props: AppProps): App {
    if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(props.name)) {
      throw new DomainError(
        "App name must be 1-63 lowercase letters, digits or hyphens, and not start or end with a hyphen",
      );
    }
    if (props.name === "holdfast") {
      throw new DomainError("The name holdfast is reserved for the dashboard's own address");
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.{1,2}$)[A-Za-z0-9._-]+$/.test(props.repo)) {
      throw new DomainError('Repo must look like "owner/name"');
    }
    // A leading hyphen would let git read the branch as a command-line option.
    if (!/^[A-Za-z0-9_][A-Za-z0-9._/-]*$/.test(props.branch) || props.branch.includes("..")) {
      throw new DomainError("Branch name is not valid");
    }
    if (!isPathInsideRepo(props.dockerfilePath)) {
      throw new DomainError("Dockerfile path must be relative and stay inside the repo");
    }
    if (
      !Number.isInteger(props.containerPort) ||
      props.containerPort < 1 ||
      props.containerPort > 65535
    ) {
      throw new DomainError("Container port must be a whole number from 1 to 65535");
    }
    // "//host/path" is a URL to another host, so a second slash is refused.
    if (!/^\/(?![/\\])\S*$/.test(props.healthPath)) {
      throw new DomainError('Health path must start with a single "/" and contain no spaces');
    }
    if (props.envFile !== undefined && !props.envFile.startsWith("/")) {
      throw new DomainError("Env file must be an absolute path");
    }
    return new App(props);
  }
}

function isPathInsideRepo(path: string): boolean {
  return /^[A-Za-z0-9._][A-Za-z0-9._/-]*$/.test(path) && !path.split("/").includes("..");
}
