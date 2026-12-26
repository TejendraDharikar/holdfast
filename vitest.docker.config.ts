import { existsSync } from "node:fs";
import { defineConfig } from "vitest/config";

if (existsSync(".env")) process.loadEnvFile(".env");

/** Slower tests that need Docker and `pnpm services`. Kept apart so `pnpm test` stays instant. */
export default defineConfig({
  test: {
    include: ["{apps,packages}/*/src/**/*.docker-test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
