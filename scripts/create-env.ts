import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

/** Copies .env.example to .env and fills in the secrets that nobody should have to invent. */
const example = await readFile(".env.example", "utf8");
const contents = example
  .replace(/^GITHUB_WEBHOOK_SECRET=$/m, `GITHUB_WEBHOOK_SECRET=${randomBytes(32).toString("hex")}`)
  .replace(/^DASHBOARD_PASSWORD=$/m, `DASHBOARD_PASSWORD=${randomBytes(18).toString("base64url")}`);

try {
  // "wx" refuses to overwrite a file, and 600 means only you can read it.
  await writeFile(".env", contents, { flag: "wx", mode: 0o600 });
  console.log("[holdfast] created .env. DASHBOARD_PASSWORD in it is your login");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  console.error("[holdfast] .env already exists, so nothing was changed");
  process.exitCode = 1;
}
