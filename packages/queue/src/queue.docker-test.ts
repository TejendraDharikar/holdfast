import { expect, it } from "vitest";
import { listenForWork, WorkNotifier } from "./index.ts";

// A numbered Redis database of its own, so a worker you have running doesn't get these messages.
const url = `${process.env["REDIS_URL"]}/15`;
const unexpected = (error: Error) => {
  throw error;
};

it("delivers every message, including those sent before anyone listened", async () => {
  const notifier = new WorkNotifier(url, unexpected);
  await notifier.notify("early");
  const received: string[] = [];
  const stop = listenForWork(url, (appId) => received.push(appId), unexpected);
  await notifier.notify("same");
  await notifier.notify("same");
  await expect.poll(() => received, { timeout: 5000 }).toEqual(["early", "same", "same"]);
  await stop();
  await notifier.close();
});

it("fails quickly when Redis is down, instead of hanging", async () => {
  const notifier = new WorkNotifier("redis://127.0.0.1:1", () => {});
  const started = Date.now();
  await expect(notifier.notify("app")).rejects.toThrow("Redis did not answer in time");
  expect(Date.now() - started).toBeLessThan(2000);
  await notifier.close();
});

it("stops within a moment when Redis is down, so a worker can always shut down", async () => {
  const notifier = new WorkNotifier("redis://127.0.0.1:1", () => {});
  const stop = listenForWork("redis://127.0.0.1:1", () => {}, () => {});
  await expect(notifier.notify("app")).rejects.toThrow();
  const started = Date.now();
  await Promise.all([notifier.close(), stop()]);
  expect(Date.now() - started).toBeLessThan(2000);
});
