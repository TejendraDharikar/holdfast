import { stripVTControlCharacters } from "node:util";
import type { LogLine, Store } from "@holdfast/db";

const FLUSH_DELAY_MS = 300;
const LONGEST_LINE = 2000;
/** Per deployment, so a build stuck in a loop can't fill the disk. */
export const MAX_OUTPUT_LINES = 5000;

interface Log {
  /** Unknown until the first save, because an earlier worker may have written lines already. */
  nextPosition: number | undefined;
  waiting: Omit<LogLine, "position">[];
  outputLines: number;
}

/**
 * Saves log lines in small batches, a few times a second. A build can print hundreds of lines at
 * once, and one database write for each would slow it down.
 *
 * Logs are helpful but never worth failing a release for, so problems are reported and dropped.
 */
export class LogWriter {
  private readonly store: Pick<Store, "addLogLines" | "lastLogPosition">;
  private readonly onProblem: (message: string) => void;
  private readonly logs = new Map<string, Log>();
  private timer: NodeJS.Timeout | undefined;
  private saving: Promise<void> = Promise.resolve();

  constructor(
    store: Pick<Store, "addLogLines" | "lastLogPosition">,
    onProblem: (message: string) => void,
  ) {
    this.store = store;
    this.onProblem = onProblem;
  }

  add(deploymentId: string, kind: LogLine["kind"], text: string): void {
    let log = this.logs.get(deploymentId);
    if (!log) this.logs.set(deploymentId, (log = { nextPosition: undefined, waiting: [], outputLines: 0 }));

    if (kind === "output" && ++log.outputLines > MAX_OUTPUT_LINES) {
      if (log.outputLines > MAX_OUTPUT_LINES + 1) return;
      [kind, text] = ["step", `more than ${MAX_OUTPUT_LINES} lines, so the rest is not saved`];
    }
    // Colours and cursor movements only make sense in a terminal.
    const plain = stripVTControlCharacters(text);
    const shortened = plain.length > LONGEST_LINE ? `${plain.slice(0, LONGEST_LINE)}…` : plain;
    log.waiting.push({ kind, text: shortened, at: new Date() });
    this.timer ??= setTimeout(() => void this.flush(), FLUSH_DELAY_MS);
  }

  /** Saves everything added so far. Never rejects. */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.saving = this.saving.then(() => this.save());
    return this.saving;
  }

  private async save(): Promise<void> {
    for (const [deploymentId, log] of this.logs) {
      const lines = log.waiting.splice(0);
      if (lines.length === 0) continue;
      try {
        const first = log.nextPosition ?? (await this.store.lastLogPosition(deploymentId)) + 1;
        log.nextPosition = first + lines.length;
        await this.store.addLogLines(
          deploymentId,
          lines.map((line, index) => ({ ...line, position: first + index })),
        );
      } catch (error) {
        const reason = error instanceof Error ? error.message.trim() : String(error);
        this.onProblem(`could not save ${lines.length} log lines: ${reason}`);
      }
    }
  }
}
