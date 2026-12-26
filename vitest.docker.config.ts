import { defineConfig } from "vitest/config";

/** Slower tests that need a running Docker. Kept apart so `pnpm test` stays instant. */
export default defineConfig({
  test: {
    include: ["apps/worker/src/**/*.docker-test.ts"],
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
});
