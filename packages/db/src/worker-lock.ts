import pg from "pg";

/** Any fixed number works, as long as nothing else in this database uses it. */
export const WORKER_LOCK_ID = 4_653_278;

/**
 * Makes sure only one worker runs at a time. Two would fight over the same containers, and a
 * starting worker would take over releases that another one is still handling.
 *
 * PostgreSQL drops the lock when the connection closes, so a killed worker never leaves it behind.
 * Returns a function that releases it.
 */
export async function takeWorkerLock(databaseUrl: string): Promise<() => Promise<void>> {
  const client = new pg.Client({ connectionString: databaseUrl, keepAlive: true });
  await client.connect();
  const { rows } = await client.query<{ taken: boolean }>(
    "SELECT pg_try_advisory_lock($1) AS taken",
    [WORKER_LOCK_ID],
  );
  if (!rows[0]?.taken) {
    await client.end();
    throw new Error("Another Holdfast worker is already running");
  }
  return () => client.end();
}
