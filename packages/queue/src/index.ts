import { Queue, Worker } from "bullmq";

const QUEUE_NAME = "holdfast-app-has-work";
const TIME_LIMIT_MS = 1000;

/**
 * Tells the worker that an app has work waiting. It carries only the app's ID: the work itself is
 * in PostgreSQL, so a lost message means a short delay and never a lost deployment.
 */
export class WorkNotifier {
  private readonly queue: Queue<{ appId: string }>;

  constructor(redisUrl: string, onError: (error: Error) => void) {
    this.queue = new Queue(QUEUE_NAME, {
      connection: { url: redisUrl },
      defaultJobOptions: { removeOnComplete: true, removeOnFail: true },
    });
    this.queue.on("error", onError);
  }

  /**
   * Fails after a second when Redis is down. BullMQ itself would wait until Redis is back, and
   * GitHub's request would wait with it. The message is still sent if Redis returns later.
   */
  async notify(appId: string): Promise<void> {
    await withTimeLimit(this.queue.add("app-has-work", { appId }));
  }

  async close(): Promise<void> {
    // Closing politely also waits for a Redis that is down, so then just hang up.
    await withTimeLimit(this.queue.close()).catch(hangUp(this.queue));
  }
}

/** Calls `onWork` for each message. Returns a function that stops listening. */
export function listenForWork(
  redisUrl: string,
  onWork: (appId: string) => void,
  onError: (error: Error) => void,
): () => Promise<void> {
  const worker = new Worker<{ appId: string }>(
    QUEUE_NAME,
    async (job) => onWork(job.data.appId),
    // BullMQ needs null here: a listener should keep trying to reconnect forever.
    { connection: { url: redisUrl, maxRetriesPerRequest: null } },
  );
  worker.on("error", onError);
  return () => withTimeLimit(worker.close()).catch(hangUp(worker));
}

/** Not waited for, because disconnecting can itself wait for a Redis that is down. */
const hangUp = (connection: { disconnect(): Promise<void> }) => () => {
  connection.disconnect().catch(() => {});
};

async function withTimeLimit(work: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("Redis did not answer in time")), TIME_LIMIT_MS);
  });
  try {
    await Promise.race([work, limit]); // race also handles a late failure of `work`
  } finally {
    clearTimeout(timer);
  }
}
