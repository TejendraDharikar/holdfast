import { resolve } from "node:path";
import { App } from "@holdfast/core";

/** Command-line options for an app's settings, shared by `app:add` and `deploy:local`. */
export const APP_OPTIONS = {
  name: { type: "string" },
  port: { type: "string", default: "3000" },
  dockerfile: { type: "string", default: "Dockerfile" },
  "health-path": { type: "string", default: "/" },
  "env-file": { type: "string" },
} as const;

export const APP_USAGE = `  --name <name>          app name, also its address (default: the repo's name)
  --port <port>          port the app listens on in its container (default: 3000)
  --dockerfile <path>    path inside the repo (default: Dockerfile)
  --health-path <path>   page that shows the app is healthy (default: /)
  --env-file <path>      environment variables for the running app`;

export function appFromOptions(
  values: {
    port: string;
    dockerfile: string;
    "health-path": string;
    "env-file"?: string | undefined;
  },
  source: { name: string; repo: string; branch: string },
): App {
  const envFile = values["env-file"];
  return App.create({
    ...source,
    id: source.name,
    dockerfilePath: values.dockerfile,
    containerPort: Number(values.port),
    healthPath: values["health-path"],
    ...(envFile === undefined ? {} : { envFile: fromUserFolder(envFile) }),
  });
}

/** pnpm runs scripts from the workspace root. INIT_CWD is where the user typed the command. */
export function fromUserFolder(path: string): string {
  return resolve(process.env["INIT_CWD"] ?? process.cwd(), path);
}
