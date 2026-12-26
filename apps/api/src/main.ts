import { Store } from "@holdfast/db";
import { WorkNotifier } from "@holdfast/queue";
import { createApi } from "./create-api.ts";

const log = (message: string) => console.log(`[api] ${message}`);
const databaseUrl = required("DATABASE_URL");
const redisUrl = required("REDIS_URL");
const webhookSecret = required("GITHUB_WEBHOOK_SECRET");
if (webhookSecret.length < 32) {
  fail("GITHUB_WEBHOOK_SECRET is too short. Create one with: openssl rand -hex 32");
}
const dashboardPassword = required("DASHBOARD_PASSWORD");
if (dashboardPassword.length < 16) {
  fail("DASHBOARD_PASSWORD needs at least 16 characters. Try: openssl rand -base64 18");
}
const appsOrigin = new URL(process.env["APPS_ORIGIN"] || "http://localhost:8080");
const port = Number(process.env["API_PORT"] ?? 4200);

let redisProblem = "";
const store = new Store(databaseUrl);
const notifier = new WorkNotifier(redisUrl, (error) => {
  // Reconnecting repeats the same error several times a second.
  if (error.message !== redisProblem) log(`Redis: ${error.message || error.name}`);
  redisProblem = error.message;
});
const api = createApi({
  store,
  notifier,
  webhookSecret,
  dashboardPassword,
  // https://example.com becomes https://my-app.example.com
  appUrl: ({ name }) => `${appsOrigin.protocol}//${name}.${appsOrigin.host}`,
  now: () => new Date(),
  log,
});

// This machine only. From outside, it is reached through a reverse proxy or a tunnel.
const server = api.listen(port, "127.0.0.1", (error) => {
  if (error) fail(`could not start: ${error.message}`);
  log(`listening on http://127.0.0.1:${port}`);
});

let stopping = false;
const shutDown = async () => {
  if (stopping) return;
  stopping = true;
  const closed = new Promise((resolve) => server.close(resolve));
  server.closeAllConnections(); // live log streams would otherwise stay open
  await closed;
  await notifier.close();
  await store.close();
  process.exit(); // a lost Redis connection would otherwise keep trying to reconnect
};
for (const name of ["SIGINT", "SIGTERM"] as const) process.on(name, () => void shutDown());

function required(name: string): string {
  return process.env[name] || fail(`${name} is not set. See .env.example`);
}

function fail(message: string): never {
  console.error(`[api] ${message}`);
  process.exit(1);
}
