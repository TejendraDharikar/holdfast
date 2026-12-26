import { Store, takeWorkerLock } from "@holdfast/db";
import { listenForWork } from "@holdfast/queue";
import { AppQueue } from "./app-queue.ts";
import { buildImage } from "./build-image.ts";
import { createReleaser } from "./create-releaser.ts";
import { DATA_DIRECTORY, fetchBranch } from "./fetch-branch.ts";
import { LogWriter } from "./log-writer.ts";
import { messageOf } from "./releaser.ts";

/** Finds work whose message was lost, and retries whatever failed. */
const SWEEP_INTERVAL_MS = 60_000;

const databaseUrl = required("DATABASE_URL");
const redisUrl = required("REDIS_URL");
const githubToken = process.env["GITHUB_TOKEN"] || undefined;

const watchSeconds = Number(process.env["WATCH_SECONDS"] || 300);
if (!(watchSeconds > 0)) fail("WATCH_SECONDS must be a number above 0");

const stop = new AbortController();
const { signal } = stop;
const log = (message: string) => console.log(`[worker] ${message}`);
const say = (appId: string, message: string) => log(`${appId}: ${message}`);

const releaseLock = await takeWorkerLock(databaseUrl);
const store = new Store(databaseUrl);
const logs = new LogWriter(store, (message) => log(message));
const queue = new AppQueue({
  store,
  releaser: createReleaser({
    store,
    say: (app, message, deployment) => {
      say(app.id, message);
      if (deployment) logs.add(deployment.id, "step", message);
    },
    policy: { watchDurationMs: watchSeconds * 1000 },
  }),
  fetchBranch: (app) => fetchBranch(app, { dataDirectory: DATA_DIRECTORY, githubToken, signal }),
  buildImage: (input) => buildImage({ ...input, signal }),
  now: () => new Date(),
  say,
  onOutput: (deployment, line) => logs.add(deployment.id, "output", line),
  signal,
});

const sweep = async () => {
  try {
    for (const appId of await store.listAppIdsWithWork()) queue.wake(appId);
  } catch (error) {
    log(`could not look for work: ${messageOf(error)}`);
  }
};

// Every app once, which also points Caddy at the right containers after a reboot.
for (const app of await store.listApps()) queue.wake(app.id);
const sweepTimer = setInterval(() => void sweep(), SWEEP_INTERVAL_MS);

let redisProblem = "";
const stopListening = listenForWork(
  redisUrl,
  (appId) => {
    redisProblem = "";
    queue.wake(appId);
  },
  (error) => {
    // Reconnecting repeats the same error several times a second.
    if (messageOf(error) !== redisProblem) log(`Redis: ${messageOf(error) || error.name}`);
    redisProblem = messageOf(error);
  },
);
log("ready");

const shutDown = async () => {
  if (signal.aborted) return;
  log("stopping. Unfinished releases continue at the next start");
  stop.abort();
  clearInterval(sweepTimer);
  await queue.idle();
  await logs.flush();
  await stopListening();
  await store.close();
  await releaseLock();
  process.exit(); // a lost Redis connection would otherwise keep trying to reconnect
};
for (const name of ["SIGINT", "SIGTERM"] as const) process.on(name, () => void shutDown());

function required(name: string): string {
  return process.env[name] || fail(`${name} is not set. See .env.example`);
}

function fail(message: string): never {
  console.error(`[worker] ${message}`);
  process.exit(1);
}
