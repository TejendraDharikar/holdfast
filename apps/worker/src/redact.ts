/** Hiding values like "true" or "3000" would ruin the logs without protecting anything. */
const SHORTEST_SECRET = 6;

/**
 * Returns a function that hides an app's environment values in a line of log output.
 *
 * It only knows exact values. A secret the app has encoded or cut in half still gets through,
 * so this is a safety net and not permission to log secrets.
 */
export function createRedactor(env: Readonly<Record<string, string>>): (line: string) => string {
  const secrets = Object.values(env)
    .flatMap((value) => [value, ...value.split(/\r?\n/), ...urlPasswords(value)])
    .map((value) => value.trim())
    .filter((value) => value.length >= SHORTEST_SECRET);

  // Longest first, so a short secret inside a longer one doesn't leave the rest visible.
  const ordered = [...new Set(secrets)].sort((a, b) => b.length - a.length);
  return (line) => ordered.reduce((text, secret) => text.replaceAll(secret, "[redacted]"), line);
}

/** Database errors often print the password on its own, without the rest of DATABASE_URL. */
function urlPasswords(value: string): string[] {
  if (!URL.canParse(value)) return [];
  const { password } = new URL(value);
  try {
    return [password, decodeURIComponent(password)];
  } catch {
    return [password];
  }
}
